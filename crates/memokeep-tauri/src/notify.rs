//! 系统通知：打包成 .app 运行时交给系统通知中心（UNUserNotificationCenter），
//! 通知显示 MemoKeep 自己的图标；osascript 发出的通知会被系统记在「脚本编辑器」名下，显示它的图标。
//! 直接运行未打包的可执行文件时没有 bundle，系统通知中心不可用（调用会抛异常），返回 None 交给调用方兜底。

use std::sync::{
    atomic::{AtomicU64, Ordering},
    mpsc, Once,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use block2::RcBlock;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, rc::Retained, runtime::Bool, AllocAnyThread};
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationSound,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

// 授权弹窗等用户点选时会一直等；超时算这次没发出去，提醒会按投递账本稍后重试。
const WAIT: Duration = Duration::from_secs(10);

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "MemoKeepNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        // 应用在前台时系统默认不弹通知；提醒和番茄钟需要照常弹出。
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            handler.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }
    }
);

fn bundled() -> bool {
    let bundle = NSBundle::mainBundle();
    bundle.bundleIdentifier().is_some() && bundle.bundlePath().to_string().ends_with(".app")
}

fn center() -> Retained<UNUserNotificationCenter> {
    static DELEGATE: Once = Once::new();
    let center = UNUserNotificationCenter::currentNotificationCenter();
    DELEGATE.call_once(|| {
        let delegate = Delegate::alloc().set_ivars(());
        // objc2 没有安全的方式初始化自定义类：这里调用 NSObject 的 init，类没有需要初始化的字段。
        #[allow(unsafe_code)]
        let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
        center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // delegate 是弱引用，整个进程期间保留。
        std::mem::forget(delegate);
    });
    center
}

fn authorized(center: &UNUserNotificationCenter) -> bool {
    let (sender, receiver) = mpsc::channel();
    let done = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        let _ = sender.send(granted.as_bool());
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &done,
    );
    receiver.recv_timeout(WAIT).unwrap_or(false)
}

fn identifier() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_nanos());
    format!("memokeep-{nanos}-{}", NEXT.fetch_add(1, Ordering::Relaxed))
}

/// 发出通知并等待系统确认。None 表示当前进程不是 .app，调用方改用别的方式。
pub(crate) fn send(title: &str, body: &str, silent: bool) -> Option<bool> {
    if !bundled() {
        return None;
    }
    let center = center();
    // 用户在系统设置里关掉了 MemoKeep 的通知时尊重这个选择，不再绕道发送。
    if !authorized(&center) {
        return Some(false);
    }
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    if !silent {
        content.setSound(Some(&UNNotificationSound::defaultSound()));
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&identifier()),
        &content,
        None,
    );
    let (sender, receiver) = mpsc::channel();
    let done = RcBlock::new(move |error: *mut NSError| {
        let _ = sender.send(error.is_null());
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&done));
    Some(receiver.recv_timeout(WAIT).unwrap_or(false))
}
