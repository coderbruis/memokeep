//! Keep explicit empty containers in their header. Reconstruct ordered tasks
//! and independent manual / automatic / dismissed memberships from child rows.
use crate::StorageError;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const TABLES: &[&str] = &[
    "plan_tasks",
    "plan_days",
    "plan_occurrences",
    "plan_completions",
];
const TEMPLATES: [&str; 2] = ["fixed", "archivedFixed"];
const COMPLETIONS: [&str; 3] = ["doneFixed", "autoFixed", "autoDismissed"];

pub(super) fn install(db: &Connection) -> Result<(), StorageError> {
    db.execute_batch("CREATE TABLE plan_tasks(scope TEXT NOT NULL,plan_id TEXT NOT NULL,
        kind TEXT NOT NULL,task_id TEXT NOT NULL,position INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(scope,plan_id,kind,task_id));
    CREATE TABLE plan_days(scope TEXT NOT NULL,plan_id TEXT NOT NULL,day_key TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(scope,plan_id,day_key));
    CREATE TABLE plan_occurrences(scope TEXT NOT NULL,plan_id TEXT NOT NULL,plan_generation INTEGER NOT NULL,
        day_key TEXT NOT NULL,task_id TEXT NOT NULL,task_generation INTEGER NOT NULL,
        kind TEXT NOT NULL,position INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(scope,plan_id,plan_generation,day_key,task_id,task_generation));
    CREATE TABLE plan_completions(scope TEXT NOT NULL,plan_id TEXT NOT NULL,plan_generation INTEGER NOT NULL,
        day_key TEXT NOT NULL,task_id TEXT NOT NULL,task_generation INTEGER NOT NULL,
        kind TEXT NOT NULL,position INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(scope,plan_id,plan_generation,day_key,task_id,task_generation,kind),
        FOREIGN KEY(scope,plan_id,plan_generation,day_key,task_id,task_generation)
        REFERENCES plan_occurrences(scope,plan_id,plan_generation,day_key,task_id,task_generation) ON UPDATE CASCADE);
    CREATE INDEX plan_occurrence_day ON plan_occurrences(scope,plan_id,day_key);
    CREATE INDEX plan_completion_day ON plan_completions(scope,plan_id,day_key);")?;
    Ok(())
}

fn take_list(row: &mut Value, key: &str) -> Vec<Value> {
    row.get_mut(key)
        .and_then(Value::as_array_mut)
        .map(std::mem::take)
        .unwrap_or_default()
}

fn append(row: &mut Value, key: &str, value: Value) -> Result<(), StorageError> {
    row.get_mut(key)
        .and_then(Value::as_array_mut)
        .ok_or(StorageError::InvalidRecord)?
        .push(value);
    Ok(())
}

pub(super) fn hydrate(
    db: &Connection,
    scope: &str,
    id: &str,
    plan: &mut Value,
) -> Result<(), StorageError> {
    let mut tasks = db.prepare_cached(
        "SELECT kind,payload FROM plan_tasks WHERE scope=?1 AND plan_id=?2 ORDER BY position",
    )?;
    let mut rows = tasks.query(params![scope, id])?;
    while let Some(row) = rows.next()? {
        append(
            plan,
            &row.get::<_, String>(0)?,
            serde_json::from_str(&row.get::<_, String>(1)?)?,
        )?;
    }
    let mut days =
        db.prepare_cached("SELECT day_key,payload FROM plan_days WHERE scope=?1 AND plan_id=?2")?;
    let mut rows = days.query(params![scope, id])?;
    while let Some(row) = rows.next()? {
        let day: String = row.get(0)?;
        plan["days"]
            .as_object_mut()
            .ok_or(StorageError::InvalidRecord)?
            .insert(day, serde_json::from_str(&row.get::<_, String>(1)?)?);
    }
    let mut instances=db.prepare_cached("SELECT o.day_key,o.payload,c.payload FROM plan_occurrences o
        LEFT JOIN plan_completions c ON c.scope=o.scope AND c.plan_id=o.plan_id AND c.plan_generation=o.plan_generation AND c.day_key=o.day_key AND c.task_id=o.task_id AND c.task_generation=o.task_generation AND c.kind='done'
        WHERE o.scope=?1 AND o.plan_id=?2 AND o.kind='tasks'
        ORDER BY o.position")?;
    // Fixed occurrences can have several completion facts. Read their ordered
    // IDs directly instead of joining them to those facts.
    let mut fixed=db.prepare_cached("SELECT day_key,payload FROM plan_occurrences WHERE scope=?1 AND plan_id=?2 AND kind='fixedIds' ORDER BY position")?;
    let mut rows = fixed.query(params![scope, id])?;
    while let Some(row) = rows.next()? {
        let day: String = row.get(0)?;
        append(
            &mut plan["days"][day],
            "fixedIds",
            serde_json::from_str(&row.get::<_, String>(1)?)?,
        )?;
    }
    let mut rows = instances.query(params![scope, id])?;
    while let Some(row) = rows.next()? {
        let day: String = row.get(0)?;
        let mut task: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        if let Some(done) = row.get::<_, Option<String>>(2)? {
            task["done"] = serde_json::from_str(&done)?;
        }
        append(&mut plan["days"][day], "tasks", task)?;
    }
    let mut stmt=db.prepare_cached("SELECT day_key,kind,payload FROM plan_completions WHERE scope=?1 AND plan_id=?2 AND kind<>'done' ORDER BY position")?;
    let mut rows = stmt.query(params![scope, id])?;
    while let Some(row) = rows.next()? {
        let day: String = row.get(0)?;
        append(
            &mut plan["days"][day],
            &row.get::<_, String>(1)?,
            serde_json::from_str(&row.get::<_, String>(2)?)?,
        )?;
    }
    Ok(())
}

fn save_day(
    db: &Connection,
    scope: &str,
    id: &str,
    generation: i64,
    key: &str,
    day: &mut Value,
) -> Result<(), StorageError> {
    let mut instances = BTreeMap::new();
    let mut facts = Vec::new();
    for kind in ["fixedIds", "tasks"] {
        for (position, mut item) in take_list(day, kind).into_iter().enumerate() {
            let task = if kind == "fixedIds" {
                &item
            } else {
                &item["id"]
            }
            .as_str()
            .ok_or(StorageError::InvalidRecord)?
            .to_owned();
            if kind == "tasks" {
                if let Some(done) = item.as_object_mut().and_then(|obj| obj.remove("done")) {
                    facts.push((task.clone(), "done", position, done));
                }
            }
            if instances.insert(task, (kind, position, item)).is_some() {
                return Err(StorageError::InvalidRecord);
            }
        }
    }
    for kind in COMPLETIONS {
        for (position, item) in take_list(day, kind).into_iter().enumerate() {
            let task = item.as_str().ok_or(StorageError::InvalidRecord)?.to_owned();
            // Older day entries can omit fixedIds and inherit their templates.
            instances
                .entry(task.clone())
                .or_insert(("implicit", 0, Value::Null));
            facts.push((task, kind, position, item));
        }
    }
    let task_generation = |task: &str| day["templateGenerations"][task].as_i64().unwrap_or(1);
    let memberships = facts
        .iter()
        .map(|(task, kind, _, _)| (task.as_str(), *kind))
        .collect::<BTreeSet<_>>();
    if memberships.len() != facts.len() {
        return Err(StorageError::InvalidRecord);
    }
    // Remove only missing identities. A completion must not drop the task,
    // its extension columns or independent automatic/manual memberships.
    for table in ["plan_completions", "plan_occurrences"] {
        let mut stmt = db.prepare_cached(&format!(
            "SELECT plan_generation,task_id,task_generation,kind FROM {table}
            WHERE scope=?1 AND plan_id=?2 AND day_key=?3"
        ))?;
        let rows = stmt
            .query_map(params![scope, id, key], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (previous, task, template, kind) in rows {
            if previous != generation
                || !instances.contains_key(&task)
                || template != task_generation(&task)
                || (table == "plan_completions"
                    && !memberships.contains(&(task.as_str(), kind.as_str())))
            {
                db.execute(
                    &format!(
                        "DELETE FROM {table} WHERE scope=?1 AND plan_id=?2 AND day_key=?3
                    AND plan_generation=?4 AND task_id=?5 AND task_generation=?6 AND kind=?7"
                    ),
                    params![scope, id, key, previous, task, template, kind],
                )?;
            }
        }
    }
    for (task, (kind, position, item)) in instances {
        db.execute("INSERT INTO plan_occurrences(scope,plan_id,plan_generation,day_key,task_id,task_generation,kind,position,payload)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
            ON CONFLICT(scope,plan_id,plan_generation,day_key,task_id,task_generation)
            DO UPDATE SET kind=excluded.kind,position=excluded.position,payload=excluded.payload
            WHERE kind<>excluded.kind OR position<>excluded.position OR payload<>excluded.payload",
            params![scope,id,generation,key,task,task_generation(&task),kind,position,item.to_string()])?;
    }
    for (task, kind, position, item) in facts {
        db.execute("INSERT INTO plan_completions(scope,plan_id,plan_generation,day_key,task_id,task_generation,kind,position,payload)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)
            ON CONFLICT(scope,plan_id,plan_generation,day_key,task_id,task_generation,kind)
            DO UPDATE SET position=excluded.position,payload=excluded.payload
            WHERE position<>excluded.position OR payload<>excluded.payload",
            params![scope,id,generation,key,task,task_generation(&task),kind,position,item.to_string()])?;
    }
    db.execute("INSERT INTO plan_days(scope,plan_id,day_key,payload) VALUES(?1,?2,?3,?4)
        ON CONFLICT(scope,plan_id,day_key) DO UPDATE SET payload=excluded.payload WHERE payload<>excluded.payload",
        params![scope,id,key,day.to_string()])?;
    Ok(())
}

pub(super) fn save(
    db: &Connection,
    scope: &str,
    id: &str,
    plan: &mut Value,
) -> Result<bool, StorageError> {
    let old: Option<String> = db
        .query_row(
            "SELECT payload FROM plans WHERE scope=?1 AND id=?2",
            params![scope, id],
            |r| r.get(0),
        )
        .optional()?;
    let mut prior = json!({});
    if let Some(old) = old {
        prior = serde_json::from_str(&old)?;
        hydrate(db, scope, id, &mut prior)?;
    }
    let prior_generation=match prior["generation"].as_i64(){
        Some(generation)=>generation,
        None=>db.query_row("SELECT plan_generation FROM plan_occurrences WHERE scope=?1 AND plan_id=?2 LIMIT 1",params![scope,id],|r|r.get(0)).optional()?.unwrap_or(1),
    };
    let generation = plan["generation"].as_i64().unwrap_or(prior_generation);
    let mut changed = false;
    for kind in TEMPLATES {
        let different = prior[kind] != plan[kind];
        let items = take_list(plan, kind);
        if !different {
            continue;
        }
        changed = true;
        let mut seen = BTreeSet::new();
        for (pos, item) in items.iter().enumerate() {
            let task = item["id"].as_str().ok_or(StorageError::InvalidRecord)?;
            if !seen.insert(task) {
                return Err(StorageError::InvalidRecord);
            }
            db.execute("INSERT INTO plan_tasks(scope,plan_id,kind,task_id,position,payload) VALUES(?1,?2,?3,?4,?5,?6)
                ON CONFLICT(scope,plan_id,kind,task_id) DO UPDATE SET position=excluded.position,payload=excluded.payload
                WHERE position<>excluded.position OR payload<>excluded.payload",params![scope,id,kind,task,pos,item.to_string()])?;
        }
        for item in prior[kind].as_array().into_iter().flatten() {
            let task = item["id"].as_str().ok_or(StorageError::InvalidRecord)?;
            if !seen.contains(task) {
                db.execute("DELETE FROM plan_tasks WHERE scope=?1 AND plan_id=?2 AND kind=?3 AND task_id=?4",params![scope,id,kind,task])?;
            }
        }
    }
    let mut days = plan
        .get_mut("days")
        .and_then(Value::as_object_mut)
        .map(std::mem::take)
        .unwrap_or_default();
    if let Some(previous) = prior["days"].as_object() {
        for (key, day) in previous {
            if generation == prior_generation && days.get(key) == Some(day) {
                days.remove(key);
                continue;
            }
            changed = true;
            if !days.contains_key(key) {
                for table in ["plan_completions", "plan_occurrences", "plan_days"] {
                    db.execute(
                        &format!(
                            "DELETE FROM {table} WHERE scope=?1 AND plan_id=?2 AND day_key=?3"
                        ),
                        params![scope, id, key],
                    )?;
                }
            }
        }
    }
    for (key, day) in &mut days {
        changed = true;
        save_day(db, scope, id, generation, key, day)?;
    }
    Ok(changed)
}

pub(super) fn remove(db: &Connection, scope: &str, id: &str) -> Result<(), StorageError> {
    for table in TABLES.iter().rev() {
        db.execute(
            &format!("DELETE FROM {table} WHERE scope=?1 AND plan_id=?2"),
            params![scope, id],
        )?;
    }
    Ok(())
}
