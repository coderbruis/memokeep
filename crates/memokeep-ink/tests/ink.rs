use memokeep_ink::*;
use serde_json::Value;

fn hex(s: &str) -> Vec<u8> {
    let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    (0..clean.len()).step_by(2).filter_map(|i| u8::from_str_radix(&clean[i..i + 2], 16).ok()).collect()
}

fn vectors() -> Value {
    let text = include_str!("vectors/stroke-v1.json");
    serde_json::from_str(text).unwrap_or(Value::Null)
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn stroke_from_case(case: &Value) -> Stroke {
    let flags = &case["flags"];
    let points = case["points"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|p| InkPoint { x: num(p, "x"), y: num(p, "y"), pressure: num(p, "pressure"), tilt: num(p, "tilt"), azimuth: num(p, "azimuth"), t: num(p, "t") })
                .collect()
        })
        .unwrap_or_default();
    Stroke {
        tool: Tool(case["tool"].as_u64().unwrap_or(0) as u8),
        color: u32::from_str_radix(case["color"].as_str().unwrap_or("0"), 16).unwrap_or(0),
        width: num(case, "width"),
        has_tilt: flags["tilt"].as_bool().unwrap_or(false),
        has_azimuth: flags["azimuth"].as_bool().unwrap_or(false),
        has_time: flags["time"].as_bool().unwrap_or(false),
        nib: case.get("nib").map(|n| Nib { flatness: num(n, "flatness"), angle: num(n, "angle") }),
        cut_start: flags["cut_start"].as_bool().unwrap_or(false),
        cut_end: flags["cut_end"].as_bool().unwrap_or(false),
        points,
    }
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-9
}

#[test]
fn vectors_encode_to_expected_bytes_and_decode_back() {
    let v = vectors();
    let cases = v["cases"].as_array().cloned().unwrap_or_default();
    assert_eq!(cases.len(), 3);
    for case in cases {
        let name = case["name"].as_str().unwrap_or("");
        let stroke = stroke_from_case(&case);
        let expected = hex(case["encoded"].as_str().unwrap_or(""));
        assert_eq!(encode(&stroke), Ok(expected.clone()), "{name}");
        let decoded = decode(&expected);
        assert!(decoded.is_ok(), "{name}");
        let Ok(decoded) = decoded else { continue };
        assert_eq!(decoded.tool, stroke.tool);
        assert_eq!(decoded.color, stroke.color);
        assert!(close(decoded.width, stroke.width), "{name}");
        assert_eq!((decoded.cut_start, decoded.cut_end), (stroke.cut_start, stroke.cut_end), "{name}");
        assert_eq!(decoded.nib.is_some(), stroke.nib.is_some(), "{name}");
        if let Some(nib) = decoded.nib {
            assert!(close(nib.flatness, case["decoded_nib"][0].as_f64().unwrap_or(-1.0)), "{name} 扁平度");
            assert!(close(nib.angle, case["decoded_nib"][1].as_f64().unwrap_or(-1.0)), "{name} 笔尖角度");
        }
        for (i, (d, s)) in decoded.points.iter().zip(&stroke.points).enumerate() {
            assert!(close(d.x, s.x) && close(d.y, s.y), "{name} 点 {i} 坐标");
            let p = case["decoded_pressure"][i].as_f64().unwrap_or(-1.0);
            assert!(close(d.pressure, p), "{name} 点 {i} 压力 {} != {p}", d.pressure);
            if stroke.has_tilt {
                let t = case["decoded_tilt"][i].as_f64().unwrap_or(-1.0);
                assert!(close(d.tilt, t), "{name} 点 {i} 倾角 {} != {t}", d.tilt);
            }
            if stroke.has_azimuth { assert!(close(d.azimuth, s.azimuth), "{name} 点 {i} 方位角"); }
            if stroke.has_time {
                let t = case["decoded_t"][i].as_f64().unwrap_or(-1.0);
                assert!(close(d.t, t), "{name} 点 {i} 时间");
            }
        }
        // 量化后的数据再编码，字节完全不变。
        assert_eq!(encode(&decoded), Ok(expected), "{name} 二次编码");
    }
}

#[test]
fn invalid_vectors_are_rejected_without_panicking() {
    let v = vectors();
    let cases = v["invalid"].as_array().cloned().unwrap_or_default();
    assert_eq!(cases.len(), 8);
    for case in cases {
        let bytes = hex(case["encoded"].as_str().unwrap_or(""));
        assert!(decode(&bytes).is_err(), "{}", case["name"]);
    }
}

#[test]
fn every_truncation_and_bit_flip_is_handled() {
    let mut points = Vec::new();
    for i in 0..50 {
        let f = f64::from(i);
        points.push(InkPoint { x: f * 3.7 - 40.0, y: (f * 0.3).sin() * 25.0, pressure: (f / 50.0), tilt: 0.3, azimuth: f * 0.2, t: f * 7.9 });
    }
    let stroke = Stroke {
        has_tilt: true,
        has_azimuth: true,
        has_time: true,
        nib: Some(Nib { flatness: 0.5, angle: 1.0 }),
        cut_start: true,
        ..Stroke::new(Tool::CALLIGRAPHY, 0x3366ccff, 3.0, points)
    };
    let bytes = encode(&stroke).unwrap_or_default();
    assert!(!bytes.is_empty());
    for len in 0..bytes.len() {
        assert!(decode(&bytes[..len]).is_err(), "截断到 {len} 字节应报错");
    }
    for i in 0..bytes.len() {
        for bit in 0..8 {
            let mut broken = bytes.clone();
            broken[i] ^= 1 << bit;
            let _ = decode(&broken); // 只要求不崩溃
        }
    }
}

#[test]
fn encoding_is_compact() {
    let points: Vec<InkPoint> = (0..200).map(|i| InkPoint::new(100.0 + f64::from(i) * 0.8, 200.0 + (f64::from(i) * 0.05).sin() * 30.0, 0.6)).collect();
    let bytes = encode(&Stroke::new(Tool::PEN, 0x000000ff, 2.0, points)).unwrap_or_default();
    // 200 点只有坐标和压力：每点不超过 4 字节，加上头部。
    assert!(bytes.len() < 200 * 4 + 32, "实际 {} 字节", bytes.len());
}

#[test]
fn encode_rejects_bad_input() {
    assert_eq!(encode(&Stroke::new(Tool::PEN, 0, 1.0, vec![])), Err(InkError::Empty));
    assert_eq!(encode(&Stroke::new(Tool::PEN, 0, 1.0, vec![InkPoint::new(f64::NAN, 0.0, 0.5)])), Err(InkError::NotFinite));
    assert_eq!(encode(&Stroke::new(Tool::PEN, 0, 1.0, vec![InkPoint::new(2e9, 0.0, 0.5)])), Err(InkError::CoordinateOutOfRange));
    assert_eq!(encode(&Stroke::new(Tool::PEN, 0, 700.0, vec![InkPoint::new(0.0, 0.0, 0.5)])), Err(InkError::WidthOutOfRange));
    let many = vec![InkPoint::new(0.0, 0.0, 0.5); MAX_POINTS + 1];
    assert_eq!(encode(&Stroke::new(Tool::PEN, 0, 1.0, many)), Err(InkError::TooManyPoints(MAX_POINTS + 1)));
}

#[test]
fn unknown_tool_is_preserved() {
    let stroke = Stroke::new(Tool(42), 0xff0000ff, 1.0, vec![InkPoint::new(1.0, 2.0, 0.5)]);
    let decoded = decode(&encode(&stroke).unwrap_or_default());
    assert_eq!(decoded.map(|s| s.tool), Ok(Tool(42)));
    // 渲染时按钢笔处理。
    assert_eq!(ToolStyle::of(Tool(42)), ToolStyle::of(Tool::PEN));
}

#[test]
fn prepare_for_commit_dedupes_and_splits_long_strokes() {
    let mut points = vec![InkPoint::new(0.0, 0.0, 0.3), InkPoint::new(0.05, 0.0, 0.9), InkPoint::new(5.0, 0.0, 0.5), InkPoint::new(5.1, 0.0, 0.5)];
    let pieces = prepare_for_commit(&Stroke::new(Tool::PEN, 0, 2.0, points.clone()), 0.25).unwrap_or_default();
    assert_eq!(pieces.len(), 1);
    let p = &pieces[0].points;
    assert_eq!(p.len(), 2);
    // 被合并的近点保留较大的压力；终点挪到抬笔位置。
    assert!(p[0].pressure > 0.85);
    // 5.1 按 1/16 量化为 5.125。
    assert!(close(p[1].x, 5.125), "终点 x = {}", p[1].x);

    points = (0..MAX_POINTS * 2 + 10).map(|i| InkPoint::new(i as f64, 0.0, 0.5)).collect();
    let pieces = prepare_for_commit(&Stroke::new(Tool::PEN, 0, 2.0, points), 0.25).unwrap_or_default();
    assert_eq!(pieces.len(), 3);
    for w in pieces.windows(2) {
        let (a, b) = (w[0].points.last(), w[1].points.first());
        assert_eq!(a.map(|p| (p.x, p.y)), b.map(|p| (p.x, p.y)), "相邻两段首尾相接");
        assert!(w[0].cut_end && w[1].cut_start, "接缝处不收尖");
    }
    assert!(!pieces[0].cut_start && !pieces[2].cut_end, "整笔两端照常收尖");
    assert!(pieces.iter().all(|s| s.points.len() <= MAX_POINTS));
}

#[test]
fn bounds_contain_the_outline() {
    let points: Vec<InkPoint> = (0..40).map(|i| InkPoint::new(f64::from(i) * 2.0, (f64::from(i) * 0.4).sin() * 10.0, f64::from(i % 10) / 10.0)).collect();
    let tools = [Tool::PEN, Tool::PENCIL, Tool::HIGHLIGHTER, Tool::BALLPOINT, Tool::FINELINER, Tool::BRUSH, Tool::CALLIGRAPHY, Tool::MARKER, Tool::CRAYON, Tool::ART_PEN_V1, Tool::ART_PEN];
    for (tool, nib) in tools.iter().flat_map(|&t| [(t, None), (t, Some(Nib { flatness: 0.9, angle: 0.7 }))]) {
        let stroke = Stroke { nib, ..Stroke::new(tool, 0, 4.0, points.clone()) };
        let b = bounds(&stroke).unwrap_or(Rect { min_x: 0.0, min_y: 0.0, max_x: 0.0, max_y: 0.0 });
        let poly = outline(&stroke);
        assert!(poly.len() > 40);
        for [x, y] in poly {
            assert!(x >= b.min_x - 1e-9 && x <= b.max_x + 1e-9 && y >= b.min_y - 1e-9 && y <= b.max_y + 1e-9, "{tool:?} 轮廓点 ({x}, {y}) 超出包围盒");
        }
    }
}

#[test]
fn art_pen_rotates_the_whole_nib_but_old_calligraphy_dots_stay_round() {
    let mut dot = Stroke::new(Tool::ART_PEN, 0, 4.0, vec![InkPoint::new(0.0, 0.0, 0.5)]);
    let extent = |s: &Stroke| outline(s).iter().fold([0.0_f64; 2], |[x, y], p| {
        [x.max(p[0].abs()), y.max(p[1].abs())]
    });
    dot.nib = Some(Nib { flatness: 1.0, angle: 0.0 });
    let [wide, thin] = extent(&dot);
    assert!(close(wide, 2.0) && thin > 0.0 && thin < 0.5);
    dot.nib = Some(Nib { flatness: 1.0, angle: std::f64::consts::FRAC_PI_2 });
    let [x, y] = extent(&dot);
    assert!(close(x, thin) && close(y, wide));
    dot.tool = Tool::CALLIGRAPHY;
    assert_eq!(extent(&dot), [2.0, 2.0]);
}

#[test]
fn original_art_pen_handles_corners_reversals_and_cut_ends() {
    let points = [(0., 0.), (20., 0.), (20., 8.), (20., 0.), (40., 0.)]
        .map(|(x, y)| InkPoint::new(x, y, 0.5));
    let mut s = Stroke::new(Tool::ART_PEN_V1, 0, 4.0, points.to_vec());
    apply_contrast(&mut s, 0.6, 0.0);
    // 长短不一的两段在转角处平滑过渡，原路折返时保持竖画力度。
    assert!(close(s.points[1].pressure, 0.5) && close(s.points[2].pressure, 0.8));
    let poly = outline(&s);
    assert!(poly.iter().flatten().all(|v| v.is_finite()));
    assert!(poly.iter().any(|[x, y]| close(*x, 20.) && *y > 10.));
    let ends = |stroke: &Stroke| outline(stroke).iter().fold([0.0_f64; 2], |[a, b], p| {
        [a.max(-p[0]), b.max(p[0] - 40.)]
    });
    let [start, end] = ends(&s);
    assert!(start > end && end > 0.);
    s.cut_end = true;
    let [same, cut] = ends(&s);
    assert!(close(same, start) && cut > start);
    s.cut_start = true;
    assert!(close(ends(&s)[0], cut));
}

#[test]
fn art_pen_separates_pressure_speed_and_direction() {
    let write = |pressure, gain, speed, step: f64, dt: f64, zoom| {
        let points = (0..41).map(|i| InkPoint {
            t: f64::from(i) * dt, ..InkPoint::new(f64::from(i) * step, 0.0, pressure)
        }).collect();
        let mut s = Stroke::new(Tool::ART_PEN, 0, 2.0, points);
        shape_input(&mut s, gain, 0.3, zoom, speed, 0.25);
        shape_art_tip(&mut s, 0.35, 0.0, zoom, speed, true);
        s.points[20].pressure
    };
    let pressure = |p| write(p, 0.48, 0.0, 1.0, 4.0, 1.0);
    let samples = [0.0, 0.25, 0.5, 0.75, 1.0].map(pressure);
    assert!(samples.windows(2).all(|pair| pair[0] < pair[1]));
    assert!(samples[2] - samples[1] > samples[1] - samples[0]);
    let speed = |step, dt, zoom| write(0.8, 0.0, 0.65, step, dt, zoom);
    assert!(speed(1.0, 16.0, 1.0) > speed(1.0, 2.0, 1.0));
    assert!(close(speed(1.0, 4.0, 1.0), speed(0.5, 2.0, 1.0)));
    assert!(close(speed(1.0, 4.0, 1.0), speed(0.5, 4.0, 2.0)));
    assert!(close(speed(1.0, 0.0, 1.0), pressure(0.5)));
    assert!(close(speed(1.0, 4.0, 1.0), write(0.1, 0.0, 0.65, 1.0, 4.0, 1.0)));
}

#[test]
fn art_pen_release_distinguishes_hooks_flicks_stops_and_cuts() {
    let write = |dx, dy, pressure, pause, cut_end| {
        let mut points: Vec<_> = (0..=20).map(|i| InkPoint {
            t: f64::from(i) * 4.0, ..InkPoint::new(0.0, f64::from(i), 0.5)
        }).collect();
        for i in 1..=4 {
            let t = f64::from(i);
            points.push(InkPoint {
                t: 80.0 + t * 4.0 + if i == 4 { pause } else { 0.0 },
                ..InkPoint::new(dx * t, 20.0 + dy * t, 0.5 + (pressure - 0.5) * t / 4.0)
            });
        }
        let mut s = Stroke::new(Tool::ART_PEN, 0, 3.0, points);
        s.cut_end = cut_end;
        shape_input(&mut s, 0.48, 0.0, 1.0, 0.45, 0.25);
        shape_art_tip(&mut s, 0.0, 0.0, 1.0, 0.45, true);
        s.points[24].pressure
    };
    let regular = write(0.0, 1.0, 0.5, 0.0, false);
    let diagonal = write(0.8, 0.6, 0.5, 0.0, false);
    assert!(diagonal < regular && write(0.8, -0.6, 0.5, 0.0, false) < diagonal);
    assert!(write(0.0, 1.0, 0.1, 0.0, false) < regular);
    assert!(write(0.0, 1.0, 0.5, 90.0, false) > regular);
    assert!(write(0.0, 1.0, 0.9, 0.0, false) > regular);
    assert!(write(0.0, 1.0, 0.5, 0.0, true) > regular);
}

#[test]
fn outline_is_deterministic_and_handles_dots() {
    let dot = Stroke::new(Tool::PEN, 0, 4.0, vec![InkPoint::new(10.0, 10.0, 0.5)]);
    let poly = outline(&dot);
    assert_eq!(poly.len(), 16);
    for [x, y] in &poly {
        assert!(((x - 10.0).hypot(y - 10.0) - 2.0).abs() < 1e-9, "圆点半径为宽度一半");
    }
    let line = Stroke::new(Tool::PEN, 0, 4.0, vec![InkPoint::new(0.0, 0.0, 0.5), InkPoint::new(10.0, 0.0, 0.5), InkPoint::new(20.0, 5.0, 0.5)]);
    assert_eq!(outline(&line), outline(&line));
    assert!(outline(&Stroke::new(Tool::PEN, 0, 4.0, vec![])).is_empty());
}

#[test]
fn outline_ends_exactly_at_the_lift_point() {
    let line = Stroke::new(Tool::HIGHLIGHTER, 0, 4.0, vec![InkPoint::new(0.0, 0.0, 0.5), InkPoint::new(10.0, 0.0, 0.5), InkPoint::new(20.0, 0.0, 0.5)]);
    let poly = outline(&line);
    let max_x = poly.iter().map(|p| p[0]).fold(f64::MIN, f64::max);
    let min_x = poly.iter().map(|p| p[0]).fold(f64::MAX, f64::min);
    // 荧光笔恒定半径 2：笔帽从 0−2 到 20+2。
    assert!((max_x - 22.0).abs() < 0.05, "max_x = {max_x}");
    assert!((min_x + 2.0).abs() < 0.05, "min_x = {min_x}");
}

#[test]
fn hit_test_follows_the_stroke() {
    let line = Stroke::new(Tool::HIGHLIGHTER, 0, 4.0, vec![InkPoint::new(0.0, 0.0, 0.5), InkPoint::new(100.0, 0.0, 0.5)]);
    assert!(hit_test(&line, 50.0, 1.5, 0.0));
    assert!(hit_test(&line, 50.0, 3.0, 1.5));
    assert!(!hit_test(&line, 50.0, 3.0, 0.5));
    assert!(!hit_test(&line, 150.0, 0.0, 5.0));
}

#[test]
fn eraser_cuts_exactly_at_the_circle_and_marks_cut_ends() {
    let points: Vec<InkPoint> = (0..=10).map(|i| InkPoint::new(f64::from(i) * 10.0, 0.0, 0.5)).collect();
    let line = Stroke::new(Tool::BRUSH, 0, 2.0, points);
    let original = line.clone();

    // 没擦到。
    assert_eq!(erase(&line, 50.0, 50.0, 5.0), None);

    // 圆心在一个点上：在圆的边界 47 和 53 处切断，只擦掉 6 个单位。
    let pieces = erase(&line, 50.0, 0.0, 3.0).unwrap_or_default();
    assert_eq!(pieces.len(), 2);
    assert!(close(pieces[0].points.last().map_or(-1.0, |p| p.x), 47.0));
    assert!(close(pieces[1].points.first().map_or(-1.0, |p| p.x), 53.0));
    assert_eq!((pieces[0].cut_start, pieces[0].cut_end), (false, true), "左段：终点被擦断");
    assert_eq!((pieces[1].cut_start, pieces[1].cut_end), (true, false), "右段：起点被擦断");
    assert_eq!(pieces[0].points.len(), 6, "0..40 加切点");

    // 圆落在两点之间：也只擦掉圆内那一小段，不会丢掉整段。
    let pieces = erase(&line, 55.0, 0.0, 2.0).unwrap_or_default();
    assert_eq!(pieces.len(), 2);
    assert!(close(pieces[0].points.last().map_or(-1.0, |p| p.x), 53.0));
    assert!(close(pieces[1].points.first().map_or(-1.0, |p| p.x), 57.0));

    // 擦掉开头：只剩一段，起点标记为擦断，终点保持原样。
    let pieces = erase(&line, 0.0, 0.0, 5.0).unwrap_or_default();
    assert_eq!(pieces.len(), 1);
    assert!(close(pieces[0].points[0].x, 5.0));
    assert_eq!((pieces[0].cut_start, pieces[0].cut_end), (true, false));

    // 擦过的一段再擦一次：已有的擦断标记保留。
    let again = erase(&pieces[0], 100.0, 0.0, 5.0).unwrap_or_default();
    assert_eq!(again.len(), 1);
    assert_eq!((again[0].cut_start, again[0].cut_end), (true, true));

    // 整笔擦掉；只剩一个点的圆点擦到就整个删掉。
    assert_eq!(erase(&line, 50.0, 0.0, 100.0), Some(vec![]));
    let dot = Stroke::new(Tool::PEN, 0, 2.0, vec![InkPoint::new(1.0, 1.0, 0.5)]);
    assert_eq!(erase(&dot, 0.0, 0.0, 2.0), Some(vec![]));
    assert_eq!(erase(&dot, 9.0, 9.0, 2.0), None);

    assert_eq!(line, original, "原笔画不可修改");
}

#[test]
fn erased_pieces_keep_the_original_outline() {
    // 毛笔两头收尖。擦断后，没擦到的部分（包括原来的收尖）与原笔完全重合：
    // 轮廓只按保存的点计算，不再平滑；收尖长度按笔宽计算，不随全长变化。
    let points: Vec<InkPoint> = (0..=100).map(|i| InkPoint::new(f64::from(i), (f64::from(i) * 0.1).sin() * 5.0, 0.6)).collect();
    let stroke = Stroke::new(Tool::BRUSH, 0, 3.0, points);
    let whole = outline(&stroke);
    let pieces = erase(&stroke, 50.0, (5.0f64).sin() * 5.0, 2.0).unwrap_or_default();
    assert_eq!(pieces.len(), 2);
    let left = outline(&pieces[0]);
    // 左边缘从起点到切口前（第 0–44 个点）的顶点完全相同。
    for i in 0..45 { assert!(close(left[i][0], whole[i][0]) && close(left[i][1], whole[i][1]), "顶点 {i}"); }
}

#[test]
fn cut_ends_are_not_tapered() {
    let points: Vec<InkPoint> = (0..=50).map(|i| InkPoint::new(f64::from(i) * 2.0, 0.0, 0.5)).collect();
    let brush = Stroke::new(Tool::BRUSH, 0, 8.0, points);
    let end_width = |s: &Stroke| outline(s).iter().filter(|p| p[0] > 99.0).map(|p| p[1].abs()).fold(0.0, f64::max);
    let tapered = end_width(&brush);
    let cut = end_width(&Stroke { cut_end: true, ..brush.clone() });
    assert!(tapered < 1.0, "毛笔终点收尖：{tapered}");
    assert!(close(cut, 4.0), "擦断的一端保持原粗细：{cut}");
}

#[test]
fn flat_nib_is_thin_along_its_angle_and_thick_across_it() {
    let horizontal: Vec<InkPoint> = (0..=20).map(|i| InkPoint::new(f64::from(i) * 5.0, 0.0, 0.5)).collect();
    let vertical: Vec<InkPoint> = (0..=20).map(|i| InkPoint::new(0.0, f64::from(i) * 5.0, 0.5)).collect();
    let nib = Some(Nib { flatness: 1.0, angle: 0.0 });
    let thickness = |pts: Vec<InkPoint>, across: usize| {
        let poly = outline(&Stroke { nib, ..Stroke::new(Tool::FINELINER, 0, 10.0, pts) });
        let (lo, hi) = poly.iter().fold((f64::MAX, f64::MIN), |(lo, hi), p| (lo.min(p[across]), hi.max(p[across])));
        hi - lo
    };
    // 笔尖水平：横线最细（10 × 0.12），竖线最粗（10）。
    assert!(close(thickness(horizontal, 1), 1.2), "横线");
    assert!(close(thickness(vertical, 0), 10.0), "竖线");
}

#[test]
fn input_processing() {
    assert!(close(adjust_pressure(0.8, 1.0), 0.8));
    assert!(close(adjust_pressure(0.8, 0.0), 0.5), "灵敏度为 0：粗细不随压力变化");
    assert!(close(adjust_pressure(0.8, 2.0), 1.0));
    assert!(close(adjust_pressure(0.3, 2.0), 0.1));

    let zigzag: Vec<InkPoint> = (0..20).map(|i| InkPoint::new(f64::from(i), if i % 2 == 0 { 0.0 } else { 4.0 }, 0.5)).collect();
    assert_eq!(stabilize(&zigzag, 0.0), zigzag, "防抖为 0 原样返回");
    let smooth = stabilize(&zigzag, 1.0);
    let amplitude = |p: &[InkPoint]| p[5..15].iter().map(|q| q.y).fold(f64::MIN, f64::max) - p[5..15].iter().map(|q| q.y).fold(f64::MAX, f64::min);
    assert!(amplitude(&smooth) < amplitude(&zigzag) / 2.0, "防抖后抖动明显变小");
    assert_eq!(smooth.last().map(|p| (p.x, p.y)), zigzag.last().map(|p| (p.x, p.y)), "终点保持在抬笔位置");
    assert!(stabilize(&[], 0.5).is_empty());
}

#[test]
fn rect_intersection() {
    let a = Rect { min_x: 0.0, min_y: 0.0, max_x: 10.0, max_y: 10.0 };
    assert!(a.intersects(&Rect { min_x: 10.0, min_y: 10.0, max_x: 20.0, max_y: 20.0 }));
    assert!(!a.intersects(&Rect { min_x: 10.1, min_y: 0.0, max_x: 20.0, max_y: 5.0 }));
}

#[test]
fn smooth_writing_preserves_corners_and_has_no_constant_speed_lag() {
    let samples = (0..100).map(|i| {
        let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
        InkPoint::new(f64::from(i) * 1.25, 0.45 * sign, 0.5 + 0.07 * sign)
    }).collect::<Vec<_>>();
    let out = stabilize(&samples, 0.32);
    assert_eq!(out.first(), samples.first());
    assert_eq!(out.last(), samples.last());
    for (p, raw) in out[2..98].iter().zip(&samples[2..98]) {
        assert!(close(p.x, raw.x));
        assert!(p.y.abs() < 0.12);
        assert!((p.pressure - 0.5).abs() < 0.02);
    }
    let corner = [(0., 0.), (10., 0.), (10., 10.), (8., 2.)].map(|(x, y)| InkPoint::new(x, y, 0.5));
    assert_eq!(stabilize(&corner, 0.5), corner);
    assert_eq!(stabilize(&samples, f64::NAN), samples);
}

#[test]
fn sparse_strokes_keep_time_order_and_tips_even_after_compaction() {
    let mut stroke = Stroke::new(Tool::PEN, 0, 2., vec![
        InkPoint::new(0., 0., 0.3),
        InkPoint { t: 10., ..InkPoint::new(40., 0., 0.7) },
        InkPoint { t: 11., ..InkPoint::new(40., 0., 0.7) },
    ]);
    shape_input(&mut stroke, 1., 0., 1., 0., 0.5);
    assert_eq!(stroke.points.iter().map(|p| p.x).collect::<Vec<_>>(), [0., 5., 35., 40.]);
    assert!(stroke.points.windows(2).all(|w| w[0].t < w[1].t && w[0].pressure < w[1].pressure));
    let mut short = Stroke::new(Tool::PEN, 0, 2., vec![InkPoint::new(0., 0., 0.5), InkPoint::new(8., 0., 0.5)]);
    shape_input(&mut short, 1., 0., 1., 0., 0.5);
    assert_eq!(short.points.iter().map(|p| p.x).collect::<Vec<_>>(), [0., 4., 8.]);
}
