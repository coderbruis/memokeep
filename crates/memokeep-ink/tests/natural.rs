use memokeep_ink::{
    decode, encode, natural::restyle, InkError, InkPoint, Stroke, Tool, MAX_POINTS,
};

fn sample(n: usize) -> Result<Vec<u8>, InkError> {
    let points = (0..n)
        .map(|i| {
            let sign = if i % 2 == 0 { 1.0 } else { -1.0 };
            InkPoint {
                x: i as f64 * 2.0,
                y: 0.375 * sign,
                pressure: 0.5 + 0.04 * sign,
                tilt: 0.35,
                azimuth: 2.0,
                t: i as f64 * 6.0,
            }
        })
        .collect();
    let mut stroke = Stroke::new(Tool::PEN, 0x123456ff, 2.0, points);
    stroke.has_tilt = true;
    stroke.has_azimuth = true;
    stroke.has_time = true;
    encode(&stroke)
}

#[test]
fn strength_reduces_jitter_without_drifting_or_resampling() -> Result<(), InkError> {
    let raw = sample(MAX_POINTS)?;
    let input = decode(&raw)?;
    let (weak, a) = restyle(&raw, 30)?.ok_or(InkError::Empty)?;
    let (strong, b) = restyle(&weak, 90)?.ok_or(InkError::Empty)?;
    assert_eq!(strong.len(), raw.len() + 2);
    assert_eq!(restyle(&raw, 90)?.ok_or(InkError::Empty)?.0, strong);
    assert_eq!(decode(&strong)?, b);
    assert_eq!(b.points.len(), MAX_POINTS);
    assert_eq!(input.points.first(), b.points.first());
    assert_eq!(input.points.last(), b.points.last());
    for i in 1..MAX_POINTS - 1 {
        let (p, q, r) = (input.points[i], a.points[i], b.points[i]);
        assert!(p.y.abs() > q.y.abs() && q.y.abs() > r.y.abs());
        assert!((p.pressure - 0.5).abs() > (r.pressure - 0.5).abs());
        assert_eq!((p.x, p.t, p.tilt, p.azimuth), (r.x, r.t, r.tilt, r.azimuth));
    }
    assert_eq!(restyle(&strong, 90)?, None);
    assert_eq!(restyle(&strong, 0)?, Some((raw, input)));
    Ok(())
}

#[test]
fn dots_corners_hooks_highlights_and_shapes_are_unchanged() -> Result<(), InkError> {
    for n in [1, 2] {
        assert_eq!(restyle(&sample(n)?, 100)?, None);
    }
    let mut s = decode(&sample(5)?)?;
    s.tool = Tool::HIGHLIGHTER;
    assert_eq!(restyle(&encode(&s)?, 100)?, None);
    let path = |x, y| InkPoint::new(x, y, 0.5);
    let hook = Stroke::new(
        Tool::PEN,
        0,
        1.0,
        vec![path(1., 0.), path(4., 0.), path(4., 8.), path(2., 7.)],
    );
    assert_eq!(restyle(&encode(&hook)?, 100)?, None);
    let closed = Stroke::new(
        Tool::FINELINER,
        0,
        1.0,
        vec![
            path(0., 0.),
            path(3., -1.),
            path(5., 0.),
            path(3., 1.),
            path(0., 0.),
        ],
    );
    assert_eq!(restyle(&encode(&closed)?, 100)?, None);
    Ok(())
}

#[test]
fn invalid_or_nested_styles_fail_closed() -> Result<(), InkError> {
    let raw = sample(12)?;
    assert!(restyle(&raw, 101).is_err());
    for header in [&[2, 0][..], &[2, 101], &[2, 50, 2, 50]] {
        let bad = [header, raw.as_slice()].concat();
        assert!(decode(&bad).is_err());
        assert!(restyle(&bad, 0).is_err());
    }
    assert!(decode(&[2, 60, 1]).is_err());
    Ok(())
}

#[test]
fn smoothing_does_not_bridge_a_right_angle_or_a_return_hook() -> Result<(), InkError> {
    // 在转角两侧都有足够多的点，较宽的窗口也不能把下一个方向拉进当前笔段。
    let mut points: Vec<_> = (0..=8).map(|x| InkPoint::new(x as f64, 0., 0.5)).collect();
    points.extend((1..=8).map(|y| InkPoint::new(8., y as f64, 0.5)));
    points.extend([InkPoint::new(7., 7., 0.5), InkPoint::new(6., 6., 0.5)]);
    let raw = encode(&Stroke::new(Tool::PEN, 0, 2., points))?;
    assert_eq!(restyle(&raw, 100)?, None);
    Ok(())
}

#[test]
fn ballpoint_tapers_only_at_the_real_end() -> Result<(), InkError> {
    let pts = (0..=16)
        .map(|x| InkPoint::new(x as f64 * 0.5, 0., 0.5))
        .collect();
    let mut stroke = Stroke::new(Tool::BALLPOINT, 0, 1.1, pts);
    let raw = encode(&stroke)?;
    let original = decode(&raw)?;
    let (styled, shown) = restyle(&raw, 50)?.ok_or(InkError::Empty)?;
    assert_eq!(&shown.points[..12], &original.points[..12]);
    assert!(shown.points[11..]
        .windows(2)
        .all(|w| w[0].pressure > w[1].pressure));
    assert!(shown
        .points
        .iter()
        .zip(&original.points)
        .all(|(a, b)| a.x == b.x && a.y == b.y));
    assert_eq!(restyle(&styled, 0)?, Some((raw, original)));
    stroke.cut_end = true;
    assert_eq!(restyle(&encode(&stroke)?, 100)?, None);
    Ok(())
}
