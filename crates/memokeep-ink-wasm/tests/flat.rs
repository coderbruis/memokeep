use memokeep_ink_wasm::flat::*;
use serde_json::Value;

fn vectors() -> Value {
    serde_json::from_str(include_str!("../../memokeep-ink/tests/vectors/stroke-v1.json")).unwrap_or_else(|e| panic!("测试向量：{e}"))
}

fn hex(s: &str) -> Vec<u8> {
    let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap_or_else(|e| panic!("{e}"))).collect()
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn case_input(case: &Value) -> (Header, Vec<f64>) {
    let flag = |k: &str| case["flags"][k].as_bool().unwrap_or(false);
    let color = u32::from_str_radix(case["color"].as_str().unwrap_or(""), 16).unwrap_or_else(|e| panic!("{e}"));
    let nib = case.get("nib");
    let flags = u8::from(flag("tilt")) | (u8::from(flag("azimuth")) << 1) | (u8::from(flag("time")) << 2) | (u8::from(nib.is_some()) << 3)
        | (u8::from(flag("cut_start")) << 4) | (u8::from(flag("cut_end")) << 5);
    let (nib_flatness, nib_angle) = nib.map_or((0.0, 0.0), |n| (num(n, "flatness"), num(n, "angle")));
    let header = Header { tool: case["tool"].as_u64().unwrap_or(0) as u8, color, width: num(case, "width"), flags, nib_flatness, nib_angle };
    let points = case["points"].as_array().map(Vec::as_slice).unwrap_or_default().iter()
        .flat_map(|p| [num(p, "x"), num(p, "y"), num(p, "pressure"), num(p, "tilt"), num(p, "azimuth"), num(p, "t")])
        .collect();
    (header, points)
}

fn line(n: usize) -> Vec<f64> {
    (0..n).flat_map(|i| [i as f64, 0.0, 0.5, 0.0, 0.0, 0.0]).collect()
}

const PEN: Header = Header { tool: 0, color: 0x1f2328ff, width: 2.0, flags: 0, nib_flatness: 0.0, nib_angle: 0.0 };

#[test]
fn commit_matches_the_shared_vectors_and_decodes_back() {
    for case in vectors()["cases"].as_array().map(Vec::as_slice).unwrap_or_default() {
        let (header, points) = case_input(case);
        let out = commit(header, &points, 0.0).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].bytes, hex(case["encoded"].as_str().unwrap_or("")), "{}", case["name"]);
        let decoded = memokeep_ink::decode(&out[0].bytes).unwrap_or_else(|e| panic!("{e}"));
        let back = header_of(&decoded);
        assert_eq!((back.tool, back.color, back.flags), (header.tool, header.color, header.flags));
        assert!((back.nib_flatness - header.nib_flatness).abs() < 0.01 && (back.nib_angle - header.nib_angle).abs() < 0.01);
        assert_eq!(points_of(&decoded).len(), points.len());
    }
}

#[test]
fn bounds_contain_the_outline() {
    let out = commit(PEN, &line(50), 0.0).unwrap_or_default();
    let [min_x, min_y, max_x, max_y] = out[0].bounds;
    let poly = outline_of_bytes(&out[0].bytes).unwrap_or_default();
    let (pairs, rest) = poly.as_chunks::<2>();
    assert!(!pairs.is_empty() && rest.is_empty());
    for &[x, y] in pairs {
        assert!(x >= min_x - 1e-9 && x <= max_x + 1e-9 && y >= min_y - 1e-9 && y <= max_y + 1e-9);
    }
}

#[test]
fn long_strokes_split_into_connected_pieces() {
    let out = commit(PEN, &line(5000), 0.0).unwrap_or_default();
    assert_eq!(out.len(), 2);
    let a = memokeep_ink::decode(&out[0].bytes).unwrap_or_else(|e| panic!("{e}"));
    let b = memokeep_ink::decode(&out[1].bytes).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(a.points.last().map(|p| p.x), b.points.first().map(|p| p.x));
}

#[test]
fn live_outline_equals_stored_outline_after_quantization() {
    let pts = line(30);
    let out = commit(PEN, &pts, 0.0).unwrap_or_default();
    let stored = outline_of_bytes(&out[0].bytes).unwrap_or_default();
    let live = to_stroke(PEN, &pts).map(|s| outline_flat(&s)).unwrap_or_default();
    // 整数坐标量化无误差；压力量化会让半径差一点，轮廓点数一致。
    assert_eq!(stored.len(), live.len());
}

#[test]
fn hit_and_erase_work_on_stored_bytes() {
    let out = commit(PEN, &line(100), 0.0).unwrap_or_default();
    let bytes = &out[0].bytes;
    assert_eq!(hit_bytes(bytes, 50.0, 0.5, 1.0).ok(), Some(true));
    assert_eq!(hit_bytes(bytes, 50.0, 30.0, 1.0).ok(), Some(false));
    assert_eq!(erase_bytes(bytes, 50.0, 30.0, 2.0).ok(), Some(None), "没擦到");
    let pieces = erase_bytes(bytes, 50.0, 0.0, 3.0).ok().flatten().unwrap_or_default();
    assert_eq!(pieces.len(), 2, "从中间擦断成两段");
    assert!(pieces[0].bounds[2] < 50.0 && pieces[1].bounds[0] > 50.0);
    // 切口在圆的边界上：47 和 53，再加上笔宽。
    assert!((pieces[0].bounds[2] - 48.0).abs() < 0.01, "{:?}", pieces[0].bounds);
    let cut = memokeep_ink::decode(&pieces[0].bytes).unwrap_or_else(|e| panic!("{e}"));
    assert!(cut.cut_end && !cut.cut_start);
    assert_eq!(erase_bytes(bytes, 50.0, 0.0, 500.0).ok(), Some(Some(Vec::new())), "整笔擦掉");
}

#[test]
fn hit_path_includes_the_exact_edge_for_dots_and_pressure_strokes() {
    for tool in 0..=10 {
        for n in [1, 12] {
            let mut points = line(n);
            points[2] = 0.95;
            let out = commit(Header { tool, ..PEN }, &points, 0.0).unwrap_or_default();
            let bytes = &out[0].bytes;
            let x = if n == 1 { 0.0 } else { 9.5 };
            for zoom in [0.25, 1.0, 4.0] {
                let tolerance = 12.0 / zoom;
                let edge = out[0].bounds[3] + tolerance;
                // 两个圆之间不补线；最后一个圆刚好碰到笔迹时才命中。
                let mut path = vec![x, -edge - 1.0, x, edge + 1e-8];
                assert_eq!(hit_path(bytes, &path, tolerance), Ok(false));
                path.extend([x, edge]);
                assert_eq!(hit_path(bytes, &path, tolerance), Ok(true));
            }
        }
    }
}

#[test]
fn prepare_input_applies_sensitivity_and_stabilization() {
    let raw: Vec<f64> = (0..10).flat_map(|i| [f64::from(i), if i % 2 == 0 { 0.0 } else { 4.0 }, 0.9, 0.0, 0.0, f64::from(i)]).collect();
    let fixed = prepare_input(&raw, 0.0, 0.0).unwrap_or_default();
    assert!(fixed.as_chunks::<6>().0.iter().all(|p| (p[2] - 0.5).abs() < 1e-12), "灵敏度为 0：压力恒为 0.5");
    assert_eq!(prepare_input(&raw, 1.0, 0.0).ok(), Some(raw.clone()), "都不处理时原样返回");
    let smooth = prepare_input(&raw, 1.0, 1.0).unwrap_or_default();
    assert_eq!(smooth.len(), raw.len());
    assert_eq!(smooth[smooth.len() - 6..smooth.len() - 4], raw[raw.len() - 6..raw.len() - 4], "终点不变");
    assert!(prepare_input(&[1.0], 1.0, 0.0).is_err());
}

#[test]
fn render_and_erase_along_a_path() {
    let out = commit(Header { tool: 5, color: 0x11223344, ..PEN }, &line(100), 0.0).unwrap_or_default();
    let (tool, color, poly) = render_bytes(&out[0].bytes).unwrap_or_default();
    assert_eq!((tool, color), (5, 0x11223344));
    assert_eq!(poly, outline_of_bytes(&out[0].bytes).unwrap_or_default());
    // 两个圆分别擦断两处：剩三段。
    let pieces = erase_path(&out[0].bytes, &[30.0, 0.0, 70.0, 0.0], 2.0).ok().flatten().unwrap_or_default();
    assert_eq!(pieces.len(), 3);
    assert_eq!(erase_path(&out[0].bytes, &[30.0, 50.0], 2.0).ok(), Some(None));
    assert!(erase_path(&out[0].bytes, &[1.0], 2.0).is_err());
}

#[test]
fn malformed_input_is_an_error_not_a_panic() {
    assert!(commit(PEN, &[1.0, 2.0, 3.0], 0.0).is_err(), "点数组长度不是 6 的倍数");
    assert!(commit(PEN, &[], 0.0).is_err());
    assert!(commit(PEN, &[f64::NAN, 0.0, 0.5, 0.0, 0.0, 0.0], 0.0).is_err());
    assert!(outline_of_bytes(&[]).is_err());
    assert!(hit_bytes(&[9, 9, 9], 0.0, 0.0, 1.0).is_err());
    assert!(hit_path(&[9, 9, 9], &[0.0, 0.0], 1.0).is_err());
    let out = commit(PEN, &line(2), 0.0).unwrap_or_default();
    assert!(hit_path(&out[0].bytes, &[0.0], 1.0).is_err());
    assert_eq!(hit_path(&out[0].bytes, &[], 1.0), Ok(false));
}
