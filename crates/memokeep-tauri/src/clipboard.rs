//! 「粘贴为纯文本」（Cmd + Shift + V）读系统剪贴板里的文字。
//! WKWebView 不给网页直接读剪贴板：navigator.clipboard.readText() 要用户再点一次系统的「粘贴」气泡，
//! 键盘快捷键里调用会直接被拒绝。这里由宿主读取，只返回纯文本，不碰图片和文件。

use objc2_app_kit::NSPasteboard;
use objc2_foundation::NSString;

/// UTI of NSPasteboardTypeString; built from a string so no extern static is read.
const PLAIN_TEXT: &str = "public.utf8-plain-text";

/// Runs on the main thread (a synchronous command), where AppKit expects pasteboard access.
#[tauri::command]
pub(crate) fn read_clipboard_text() -> String {
    let board = NSPasteboard::generalPasteboard();
    board
        .stringForType(&NSString::from_str(PLAIN_TEXT))
        .map(|text| text.to_string())
        .unwrap_or_default()
}
