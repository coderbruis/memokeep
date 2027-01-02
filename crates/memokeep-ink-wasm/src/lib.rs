//! `memokeep-ink` 的 WASM 绑定。只做数据搬运，规则全部在 `memokeep-ink`。
//!
//! 构建：`node scripts/build-ink-wasm.cjs`（输出 ES 模块，给 Web Worker 加载）。

pub mod flat;

use flat::{Encoded, Header};
use wasm_bindgen::prelude::*;

fn js_err(e: memokeep_ink::InkError) -> JsError {
    JsError::new(&e.to_string())
}

/// 笔画格式版本。
#[wasm_bindgen(js_name = formatVersion)]
pub fn format_version() -> u8 {
    memokeep_ink::FORMAT_VERSION
}

/// 笔画属性：工具、颜色、宽度、标记位和扁笔尖参数。书写中和提交时用同一个对象。
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub struct StrokeStyle(Header, BrushInput);

#[derive(Clone, Copy, Default)]
struct BrushInput {
    pen: memokeep_ink::PenInput,
    predicted: usize,
    finished: bool,
    sharpness: Option<f64>,
    pattern: u8,
    streamline: f64,
    contrast: f64,
    wave_height: f64,
    wave_width: f64,
}

#[wasm_bindgen]
impl StrokeStyle {
    /// `flags` 与笔画格式相同（bit3 为扁笔尖）；没有扁笔尖时 `nib_flatness`、`nib_angle` 被忽略。
    #[wasm_bindgen(constructor)]
    pub fn new(tool: u8, color: u32, width: f64, flags: u8, nib_flatness: f64, nib_angle: f64) -> StrokeStyle {
        StrokeStyle(Header { tool, color, width, flags, nib_flatness, nib_angle }, BrushInput::default())
    }
    #[wasm_bindgen(setter)]
    pub fn set_finished(&mut self, value: bool) { self.1.finished = value; }
    #[wasm_bindgen(js_name = setPenInput)]
    pub fn set_pen_input(&mut self, soft_start: bool, adaptive: bool, pressure: bool, history: usize, predicted: usize) {
        use memokeep_ink::{PenInput, Tool};
        if matches!(Tool(self.0.tool), Tool::PEN | Tool::ART_PEN) {
            self.1.pen = PenInput { soft_start, adaptive, pressure, history };
            self.1.predicted = predicted.min(2);
        }
    }
    #[wasm_bindgen(setter)]
    pub fn set_sharpness(&mut self, value: f64) { self.1.sharpness = Some(value); }
    #[wasm_bindgen(setter)]
    pub fn set_pattern(&mut self, value: u8) { self.1.pattern = value; }
    #[wasm_bindgen(setter)]
    pub fn set_streamline(&mut self, value: f64) { self.1.streamline = value; }
    #[wasm_bindgen(setter)]
    pub fn set_contrast(&mut self, value: f64) { self.1.contrast = value; }
    #[wasm_bindgen(setter, js_name = waveHeight)]
    pub fn set_wave_height(&mut self, value: f64) { self.1.wave_height = value; }
    #[wasm_bindgen(setter, js_name = waveWidth)]
    pub fn set_wave_width(&mut self, value: f64) { self.1.wave_width = value; }
    #[wasm_bindgen(getter)]
    pub fn tool(&self) -> u8 {
        self.0.tool
    }
    #[wasm_bindgen(getter)]
    pub fn color(&self) -> u32 {
        self.0.color
    }
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> f64 {
        self.0.width
    }
    #[wasm_bindgen(getter)]
    pub fn flags(&self) -> u8 {
        self.0.flags
    }
    #[wasm_bindgen(getter, js_name = nibFlatness)]
    pub fn nib_flatness(&self) -> f64 {
        self.0.nib_flatness
    }
    #[wasm_bindgen(getter, js_name = nibAngle)]
    pub fn nib_angle(&self) -> f64 {
        self.0.nib_angle
    }
    /// 艺术钢笔的笔尖方向跟随选区旋转、翻转，保留已写好的粗细关系。
    #[wasm_bindgen(js_name = transformedNibAngle)]
    pub fn transformed_nib_angle(&self, sx: f64, sy: f64, angle: f64) -> f64 {
        if !memokeep_ink::Tool(self.0.tool).is_art_pen() { return self.0.nib_angle; }
        let (sin, cos) = self.0.nib_angle.sin_cos();
        (sy * sin).atan2(sx * cos) + angle
    }
}

/// 一笔编码结果。
#[wasm_bindgen]
pub struct EncodedStroke(Encoded);

#[wasm_bindgen]
impl EncodedStroke {
    /// 笔迹二进制，写进元素的 `payload`。
    #[wasm_bindgen(getter)]
    pub fn bytes(&self) -> Vec<u8> {
        self.0.bytes.clone()
    }
    /// `[min_x, min_y, max_x, max_y]`，含笔宽。
    #[wasm_bindgen(getter)]
    pub fn bounds(&self) -> Vec<f64> {
        self.0.bounds.to_vec()
    }
}

/// 解码得到的一笔。
#[wasm_bindgen]
pub struct DecodedStroke {
    style: StrokeStyle,
    strength: u8,
    points: Vec<f64>,
}

#[wasm_bindgen]
impl DecodedStroke {
    #[wasm_bindgen(getter)]
    pub fn strength(&self) -> u8 { self.strength }

    #[wasm_bindgen(getter)]
    pub fn style(&self) -> StrokeStyle {
        self.style
    }
    /// 每点 6 个数：`x, y, pressure, tilt, azimuth, t`。
    #[wasm_bindgen(getter)]
    pub fn points(&self) -> Vec<f64> {
        self.points.clone()
    }
}

fn wrap(list: Vec<Encoded>) -> Vec<EncodedStroke> {
    list.into_iter().map(EncodedStroke).collect()
}

/// 输入处理：按压力灵敏度换算压力（`pressure_gain` 1 为不变，0 为粗细固定），再防抖（`stabilization` 0–1）。
/// 书写中每帧和抬笔时都对整笔原始点调用，结果用于显示和 [`commit_stroke`]。
#[wasm_bindgen(js_name = prepareInput)]
pub fn prepare_input(points: &[f64], pressure_gain: f64, stabilization: f64) -> Result<Vec<f64>, JsError> {
    flat::prepare_input(points, pressure_gain, stabilization).map_err(js_err)
}

// 书写路径一次跨过 WASM 边界。缩放和速度响应只参与输入，不写入格式。
fn writing(style: &StrokeStyle, points: &[f64], gain: f64, amount: f64, zoom: f64, speed: f64, tolerance: f64) -> Result<memokeep_ink::Stroke, JsError> {
    let mut stroke = flat::to_stroke(style.0, points).map_err(js_err)?;
    memokeep_ink::streamline(&mut stroke.points, style.1.streamline, zoom);
    memokeep_ink::shape_pen_input(&mut stroke, gain, amount, zoom, speed, tolerance, style.1.pen);
    if stroke.tool == memokeep_ink::Tool::ART_PEN {
        memokeep_ink::shape_art_tip(&mut stroke, style.1.contrast, style.0.nib_angle, zoom, speed, style.1.finished);
    } else if matches!(stroke.tool, memokeep_ink::Tool::CALLIGRAPHY | memokeep_ink::Tool::ART_PEN_V1) {
        memokeep_ink::apply_contrast(&mut stroke, style.1.contrast, style.0.nib_angle);
    }
    if let Some(sharpness) = style.1.sharpness {
        memokeep_ink::shape_pen_tip(&mut stroke, sharpness, style.1.pen.soft_start);
    }
    Ok(stroke)
}

fn patterned(style: &StrokeStyle, stroke: &memokeep_ink::Stroke) -> Result<Option<Vec<memokeep_ink::Stroke>>, JsError> {
    use memokeep_ink::{geometry, Tool};
    let opts = style.1;
    match (stroke.tool, opts.pattern) {
        (Tool::HIGHLIGHTER | Tool::BALLPOINT | Tool::FINELINER, 1 | 2) =>
            geometry::highlight_segments(stroke, opts.pattern == 1).map(Some).map_err(js_err),
        (Tool::FINELINER, 3..=5) =>
            geometry::underline(stroke, opts.pattern, opts.wave_height, opts.wave_width).map(Some).map_err(js_err),
        _ => Ok(None),
    }
}

#[wasm_bindgen(js_name = previewWriting)]
pub fn preview_writing(style: &StrokeStyle, points: &[f64], gain: f64, amount: f64, zoom: f64, speed: f64, tolerance: f64) -> Result<Vec<f64>, JsError> {
    // 预测只延伸笔尖，不能参与真实笔画的压力、转向、收锋或去重。
    let end = points.len().saturating_sub(style.1.predicted * flat::POINT_STRIDE);
    let mut stroke = writing(style, &points[..end], gain, amount, zoom, speed, tolerance)?;
    if end < points.len() {
        if let Some(tip) = stroke.points.last().copied() {
            for sample in points[end..].chunks_exact(flat::POINT_STRIDE) {
                stroke.points.push(memokeep_ink::InkPoint { x: sample[0], y: sample[1], ..tip });
            }
        }
    }
    let Some(pieces) = patterned(style, &stroke)? else { return Ok(flat::outline_flat(&stroke)); };
    // 各闭合轮廓间沿同一条边往返，填充时不会把间隔连起来。
    let mut polygon = Vec::new();
    for piece in pieces {
        let ring = flat::outline_flat(&piece);
        polygon.extend_from_slice(&ring);
        polygon.extend_from_slice(&ring[..2]);
        polygon.extend_from_within(..2);
    }
    Ok(polygon)
}

#[wasm_bindgen(js_name = commitWriting)]
pub fn commit_writing(style: &StrokeStyle, points: &[f64], gain: f64, amount: f64, zoom: f64, speed: f64, tolerance: f64) -> Result<Vec<EncodedStroke>, JsError> {
    let mut input = *style;
    input.1.finished = true;
    let stroke = writing(&input, points, gain, amount, zoom, speed, tolerance)?;
    let Some(pieces) = patterned(style, &stroke)? else { return flat::encode_writing(&stroke).map(wrap).map_err(js_err); };
    let mut encoded = Vec::new();
    for piece in pieces {
        encoded.extend(flat::encode_writing(&piece).map_err(js_err)?);
    }
    Ok(wrap(encoded))
}

/// 抬笔提交：去冗余点、切分（超过 4096 点）、量化并编码。`points` 是 [`prepare_input`] 的结果。
#[wasm_bindgen(js_name = commitStroke)]
pub fn commit_stroke(style: &StrokeStyle, points: &[f64], min_distance: f64) -> Result<Vec<EncodedStroke>, JsError> {
    flat::commit(style.0, points, min_distance).map(wrap).map_err(js_err)
}

#[wasm_bindgen(js_name = decodeStroke)]
pub fn decode_stroke(bytes: &[u8]) -> Result<DecodedStroke, JsError> {
    let s = memokeep_ink::decode(bytes).map_err(js_err)?;
    let (_, strength) = memokeep_ink::natural::original(bytes).map_err(js_err)?;
    Ok(DecodedStroke { style: StrokeStyle(flat::header_of(&s), BrushInput::default()), strength, points: flat::points_of(&s) })
}

/// 平移、缩放和换色均变换原迹，再复用同一美化强度。
#[wasm_bindgen(js_name = decodeOriginal)]
pub fn decode_original(bytes: &[u8]) -> Result<DecodedStroke, JsError> {
    let (raw, strength) = memokeep_ink::natural::original(bytes).map_err(js_err)?;
    let mut decoded = decode_stroke(raw)?;
    decoded.strength = strength;
    Ok(decoded)
}

#[wasm_bindgen(js_name = restyleStroke)]
pub fn restyle_stroke(bytes: &[u8], strength: u8) -> Result<Option<EncodedStroke>, JsError> {
    flat::restyle(bytes, strength).map(|value| value.map(EncodedStroke)).map_err(js_err)
}

/// 书写中的笔画轮廓（未提交），扁平 `x0, y0, x1, y1, …`。
#[wasm_bindgen(js_name = outlinePoints)]
pub fn outline_points(style: &StrokeStyle, points: &[f64]) -> Result<Vec<f64>, JsError> {
    let s = flat::to_stroke(style.0, points).map_err(js_err)?;
    Ok(flat::outline_flat(&s))
}

/// 已存储笔画的轮廓。
#[wasm_bindgen(js_name = outlineBytes)]
pub fn outline_bytes(bytes: &[u8]) -> Result<Vec<f64>, JsError> {
    flat::outline_of_bytes(bytes).map_err(js_err)
}

/// 渲染用：工具、颜色和轮廓。
#[wasm_bindgen]
pub struct RenderedStroke {
    tool: u8,
    color: u32,
    polygon: Vec<f64>,
}

#[wasm_bindgen]
impl RenderedStroke {
    #[wasm_bindgen(getter)]
    pub fn tool(&self) -> u8 {
        self.tool
    }
    #[wasm_bindgen(getter)]
    pub fn color(&self) -> u32 {
        self.color
    }
    /// 扁平 `x0, y0, x1, y1, …`。
    #[wasm_bindgen(getter)]
    pub fn polygon(&self) -> Vec<f64> {
        self.polygon.clone()
    }
}

#[wasm_bindgen(js_name = renderStroke)]
pub fn render_stroke(bytes: &[u8]) -> Result<RenderedStroke, JsError> {
    let (tool, color, polygon) = flat::render_bytes(bytes).map_err(js_err)?;
    Ok(RenderedStroke { tool, color, polygon })
}

/// 橡皮沿路径擦：`circles` 为扁平的圆心 `x0, y0, x1, y1, …`，半径相同。没擦到返回 `undefined`。
#[wasm_bindgen(js_name = erasePath)]
pub fn erase_path(bytes: &[u8], circles: &[f64], r: f64) -> Result<Option<Vec<EncodedStroke>>, JsError> {
    Ok(flat::erase_path(bytes, circles, r).map_err(js_err)?.map(wrap))
}

#[wasm_bindgen(js_name = hitTest)]
pub fn hit_test(bytes: &[u8], x: f64, y: f64, tolerance: f64) -> Result<bool, JsError> {
    flat::hit_bytes(bytes, x, y, tolerance).map_err(js_err)
}

/// 整笔擦除：只解码一次，测试所有圆心 `x0, y0, x1, y1, …`。
#[wasm_bindgen(js_name = hitPath)]
pub fn hit_path(bytes: &[u8], circles: &[f64], tolerance: f64) -> Result<bool, JsError> {
    flat::hit_path(bytes, circles, tolerance).map_err(js_err)
}

/// 橡皮擦：在圆的边界上切断。没擦到返回 `undefined`；擦到返回剩下的几段（空数组表示整笔擦掉）。
#[wasm_bindgen(js_name = eraseStroke)]
pub fn erase_stroke(bytes: &[u8], cx: f64, cy: f64, r: f64) -> Result<Option<Vec<EncodedStroke>>, JsError> {
    Ok(flat::erase_bytes(bytes, cx, cy, r).map_err(js_err)?.map(wrap))
}
