/**
 * 解码得到的一笔。
 */
export class DecodedStroke {
    static __wrap(ptr) {
        const obj = Object.create(DecodedStroke.prototype);
        obj.__wbg_ptr = ptr;
        DecodedStrokeFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        DecodedStrokeFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_decodedstroke_free(ptr, 0);
    }
    /**
     * 每点 6 个数：`x, y, pressure, tilt, azimuth, t`。
     * @returns {Float64Array}
     */
    get points() {
        const ret = wasm.decodedstroke_points(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get strength() {
        const ret = wasm.decodedstroke_strength(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {StrokeStyle}
     */
    get style() {
        const ret = wasm.decodedstroke_style(this.__wbg_ptr);
        return StrokeStyle.__wrap(ret);
    }
}
if (Symbol.dispose) DecodedStroke.prototype[Symbol.dispose] = DecodedStroke.prototype.free;

/**
 * 一笔编码结果。
 */
export class EncodedStroke {
    static __wrap(ptr) {
        const obj = Object.create(EncodedStroke.prototype);
        obj.__wbg_ptr = ptr;
        EncodedStrokeFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        EncodedStrokeFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_encodedstroke_free(ptr, 0);
    }
    /**
     * `[min_x, min_y, max_x, max_y]`，含笔宽。
     * @returns {Float64Array}
     */
    get bounds() {
        const ret = wasm.encodedstroke_bounds(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * 笔迹二进制，写进元素的 `payload`。
     * @returns {Uint8Array}
     */
    get bytes() {
        const ret = wasm.encodedstroke_bytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) EncodedStroke.prototype[Symbol.dispose] = EncodedStroke.prototype.free;

/**
 * 渲染用：工具、颜色和轮廓。
 */
export class RenderedStroke {
    static __wrap(ptr) {
        const obj = Object.create(RenderedStroke.prototype);
        obj.__wbg_ptr = ptr;
        RenderedStrokeFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RenderedStrokeFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_renderedstroke_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get color() {
        const ret = wasm.renderedstroke_color(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * 扁平 `x0, y0, x1, y1, …`。
     * @returns {Float64Array}
     */
    get polygon() {
        const ret = wasm.renderedstroke_polygon(this.__wbg_ptr);
        var v1 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @returns {number}
     */
    get tool() {
        const ret = wasm.renderedstroke_tool(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) RenderedStroke.prototype[Symbol.dispose] = RenderedStroke.prototype.free;

/**
 * 笔画属性：工具、颜色、宽度、标记位和扁笔尖参数。书写中和提交时用同一个对象。
 */
export class StrokeStyle {
    static __wrap(ptr) {
        const obj = Object.create(StrokeStyle.prototype);
        obj.__wbg_ptr = ptr;
        StrokeStyleFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        StrokeStyleFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_strokestyle_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get color() {
        const ret = wasm.strokestyle_color(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get flags() {
        const ret = wasm.strokestyle_flags(this.__wbg_ptr);
        return ret;
    }
    /**
     * `flags` 与笔画格式相同（bit3 为扁笔尖）；没有扁笔尖时 `nib_flatness`、`nib_angle` 被忽略。
     * @param {number} tool
     * @param {number} color
     * @param {number} width
     * @param {number} flags
     * @param {number} nib_flatness
     * @param {number} nib_angle
     */
    constructor(tool, color, width, flags, nib_flatness, nib_angle) {
        const ret = wasm.strokestyle_new(tool, color, width, flags, nib_flatness, nib_angle);
        this.__wbg_ptr = ret;
        StrokeStyleFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {number}
     */
    get nibAngle() {
        const ret = wasm.strokestyle_nibAngle(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get nibFlatness() {
        const ret = wasm.strokestyle_nibFlatness(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {boolean} soft_start
     * @param {boolean} adaptive
     * @param {boolean} pressure
     * @param {number} history
     * @param {number} predicted
     */
    setPenInput(soft_start, adaptive, pressure, history, predicted) {
        wasm.strokestyle_setPenInput(this.__wbg_ptr, soft_start, adaptive, pressure, history, predicted);
    }
    /**
     * @param {number} value
     */
    set contrast(value) {
        wasm.strokestyle_set_contrast(this.__wbg_ptr, value);
    }
    /**
     * @param {boolean} value
     */
    set finished(value) {
        wasm.strokestyle_set_finished(this.__wbg_ptr, value);
    }
    /**
     * @param {number} value
     */
    set pattern(value) {
        wasm.strokestyle_set_pattern(this.__wbg_ptr, value);
    }
    /**
     * @param {number} value
     */
    set sharpness(value) {
        wasm.strokestyle_set_sharpness(this.__wbg_ptr, value);
    }
    /**
     * @param {number} value
     */
    set streamline(value) {
        wasm.strokestyle_set_streamline(this.__wbg_ptr, value);
    }
    /**
     * @param {number} value
     */
    set waveHeight(value) {
        wasm.strokestyle_set_waveHeight(this.__wbg_ptr, value);
    }
    /**
     * @param {number} value
     */
    set waveWidth(value) {
        wasm.strokestyle_set_waveWidth(this.__wbg_ptr, value);
    }
    /**
     * @returns {number}
     */
    get tool() {
        const ret = wasm.strokestyle_tool(this.__wbg_ptr);
        return ret;
    }
    /**
     * 艺术钢笔的笔尖方向跟随选区旋转、翻转，保留已写好的粗细关系。
     * @param {number} sx
     * @param {number} sy
     * @param {number} angle
     * @returns {number}
     */
    transformedNibAngle(sx, sy, angle) {
        const ret = wasm.strokestyle_transformedNibAngle(this.__wbg_ptr, sx, sy, angle);
        return ret;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.strokestyle_width(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) StrokeStyle.prototype[Symbol.dispose] = StrokeStyle.prototype.free;

/**
 * 抬笔提交：去冗余点、切分（超过 4096 点）、量化并编码。`points` 是 [`prepare_input`] 的结果。
 * @param {StrokeStyle} style
 * @param {Float64Array | number[]} points
 * @param {number} min_distance
 * @returns {EncodedStroke[]}
 */
export function commitStroke(style, points, min_distance) {
    _assertClass(style, StrokeStyle);
    const val2 = +min_distance;
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.commitStroke(style.__wbg_ptr, ptr0, len0, val2);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v3 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v3;
}

/**
 * @param {StrokeStyle} style
 * @param {Float64Array | number[]} points
 * @param {number} gain
 * @param {number} amount
 * @param {number} zoom
 * @param {number} speed
 * @param {number} tolerance
 * @returns {EncodedStroke[]}
 */
export function commitWriting(style, points, gain, amount, zoom, speed, tolerance) {
    _assertClass(style, StrokeStyle);
    const val2 = +gain;
    const val3 = +amount;
    const val4 = +zoom;
    const val5 = +speed;
    const val6 = +tolerance;
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.commitWriting(style.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v7 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v7;
}

/**
 * 平移、缩放和换色均变换原迹，再复用同一美化强度。
 * @param {Uint8Array | number[]} bytes
 * @returns {DecodedStroke}
 */
export function decodeOriginal(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decodeOriginal(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedStroke.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} bytes
 * @returns {DecodedStroke}
 */
export function decodeStroke(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.decodeStroke(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return DecodedStroke.__wrap(ret[0]);
}

/**
 * 橡皮沿路径擦：`circles` 为扁平的圆心 `x0, y0, x1, y1, …`，半径相同。没擦到返回 `undefined`。
 * @param {Uint8Array | number[]} bytes
 * @param {Float64Array | number[]} circles
 * @param {number} r
 * @returns {EncodedStroke[] | undefined}
 */
export function erasePath(bytes, circles, r) {
    const val3 = +r;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(circles, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.erasePath(ptr0, len0, ptr1, len1, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    let v4;
    if (ret[0] !== 0) {
        v4 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    }
    return v4;
}

/**
 * 橡皮擦：在圆的边界上切断。没擦到返回 `undefined`；擦到返回剩下的几段（空数组表示整笔擦掉）。
 * @param {Uint8Array | number[]} bytes
 * @param {number} cx
 * @param {number} cy
 * @param {number} r
 * @returns {EncodedStroke[] | undefined}
 */
export function eraseStroke(bytes, cx, cy, r) {
    const val2 = +cx;
    const val3 = +cy;
    const val4 = +r;
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.eraseStroke(ptr0, len0, val2, val3, val4);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    let v5;
    if (ret[0] !== 0) {
        v5 = getArrayJsValueFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    }
    return v5;
}

/**
 * 笔画格式版本。
 * @returns {number}
 */
export function formatVersion() {
    const ret = wasm.formatVersion();
    return ret;
}

/**
 * 整笔擦除：只解码一次，测试所有圆心 `x0, y0, x1, y1, …`。
 * @param {Uint8Array | number[]} bytes
 * @param {Float64Array | number[]} circles
 * @param {number} tolerance
 * @returns {boolean}
 */
export function hitPath(bytes, circles, tolerance) {
    const val3 = +tolerance;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayF64ToWasm0(circles, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 8, 8); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.hitPath(ptr0, len0, ptr1, len1, val3);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * @param {Uint8Array | number[]} bytes
 * @param {number} x
 * @param {number} y
 * @param {number} tolerance
 * @returns {boolean}
 */
export function hitTest(bytes, x, y, tolerance) {
    const val2 = +x;
    const val3 = +y;
    const val4 = +tolerance;
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.hitTest(ptr0, len0, val2, val3, val4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * 已存储笔画的轮廓。
 * @param {Uint8Array | number[]} bytes
 * @returns {Float64Array}
 */
export function outlineBytes(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.outlineBytes(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * 书写中的笔画轮廓（未提交），扁平 `x0, y0, x1, y1, …`。
 * @param {StrokeStyle} style
 * @param {Float64Array | number[]} points
 * @returns {Float64Array}
 */
export function outlinePoints(style, points) {
    _assertClass(style, StrokeStyle);
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.outlinePoints(style.__wbg_ptr, ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * 输入处理：按压力灵敏度换算压力（`pressure_gain` 1 为不变，0 为粗细固定），再防抖（`stabilization` 0–1）。
 * 书写中每帧和抬笔时都对整笔原始点调用，结果用于显示和 [`commit_stroke`]。
 * @param {Float64Array | number[]} points
 * @param {number} pressure_gain
 * @param {number} stabilization
 * @returns {Float64Array}
 */
export function prepareInput(points, pressure_gain, stabilization) {
    const val2 = +pressure_gain;
    const val3 = +stabilization;
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.prepareInput(ptr0, len0, val2, val3);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v4 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v4;
}

/**
 * @param {StrokeStyle} style
 * @param {Float64Array | number[]} points
 * @param {number} gain
 * @param {number} amount
 * @param {number} zoom
 * @param {number} speed
 * @param {number} tolerance
 * @returns {Float64Array}
 */
export function previewWriting(style, points, gain, amount, zoom, speed, tolerance) {
    _assertClass(style, StrokeStyle);
    const val2 = +gain;
    const val3 = +amount;
    const val4 = +zoom;
    const val5 = +speed;
    const val6 = +tolerance;
    const ptr0 = passArrayF64ToWasm0(points, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.previewWriting(style.__wbg_ptr, ptr0, len0, val2, val3, val4, val5, val6);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v7 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v7;
}

/**
 * @param {Uint8Array | number[]} bytes
 * @returns {RenderedStroke}
 */
export function renderStroke(bytes) {
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.renderStroke(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return RenderedStroke.__wrap(ret[0]);
}

/**
 * @param {Uint8Array | number[]} bytes
 * @param {number} strength
 * @returns {EncodedStroke | undefined}
 */
export function restyleStroke(bytes, strength) {
    const val2 = +strength;
    const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.restyleStroke(ptr0, len0, val2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] === 0 ? undefined : EncodedStroke.__wrap(ret[0]);
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_encodedstroke_new: function(arg0) {
            const ret = EncodedStroke.__wrap(arg0);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./memokeep_ink_wasm_bg.js": import0,
    };
}

const DecodedStrokeFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_decodedstroke_free(ptr, 1));
const EncodedStrokeFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_encodedstroke_free(ptr, 1));
const RenderedStrokeFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_renderedstroke_free(ptr, 1));
const StrokeStyleFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_strokestyle_free(ptr, 1));

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayF64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getFloat64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('memokeep_ink_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
