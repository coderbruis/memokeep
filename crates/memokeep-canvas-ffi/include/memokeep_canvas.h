// 画布存储的 C 接口（memokeep-canvas-ffi）。
// 请求和结果都是 UTF-8 JSON；结果一定是 {"ok":true,"value":…} 或 {"ok":false,"code":"…","message":"…"}，
// 不会因为 Rust 出错让 App 崩溃。返回的字符串必须用 mk_canvas_free 释放。
#ifndef MEMOKEEP_CANVAS_H
#define MEMOKEEP_CANVAS_H
#include <stdbool.h>
#ifdef __cplusplus
extern "C" {
#endif

// db_path：canvas.sqlite3 的路径（目录需已存在）。request：{"op":"list"} 等，见 src/lib.rs。
char *mk_canvas_call(const char *db_path, const char *request);
// 原生层校验 Pro 权益后调用；网页无法改这个值。默认 false（免费版 3 张可写）。
void mk_canvas_set_unlimited(bool unlimited);
// 关闭某个库（例如恢复备份前）。之后的调用会重新打开。
void mk_canvas_close(const char *db_path);
void mk_canvas_free(char *value);

#ifdef __cplusplus
}
#endif
#endif
