//! Public AppKit file input paths that would skip the reviewed file picker.
use super::*;
use objc2::runtime::AnyObject;

// SAFETY: The subclass is main-thread only, uses WKWebView's designated
// initializer, owns no additional state, and matches the AppKit selectors.
define_class!(
    #[unsafe(super(WKWebView, NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    struct CairnPage;

    impl CairnPage {
        #[unsafe(method(draggingEntered:))]
        fn drag_entered(&self, _: &AnyObject) -> NSDragOperation {
            NSDragOperation::None
        }
        #[unsafe(method(draggingUpdated:))]
        fn drag_updated(&self, _: &AnyObject) -> NSDragOperation {
            NSDragOperation::None
        }
        #[unsafe(method(performDragOperation:))]
        fn drop_data(&self, _: &AnyObject) -> bool { false }

        #[unsafe(method(paste:))]
        unsafe fn paste(&self, sender: *mut AnyObject) {
            let board = NSPasteboard::generalPasteboard();
            // Only inspect advertised formats in response to a paste gesture.
            let files = NSArray::from_slice(&[
                NSPasteboardTypeFileURL, NSPasteboardTypePNG, NSPasteboardTypeTIFF,
                NSPasteboardTypePDF, NSPasteboardTypeRTFD, NSPasteboardTypeSound,
                ns_string!("NSFilenamesPboardType"), ns_string!("public.jpeg"),
            ]);
            if board.availableTypeFromArray(&files).is_some() ||
                board.availableTypeFromArray(&NSArray::from_slice(&[NSPasteboardTypeString])).is_none() {
                return;
            }
            let _: () = msg_send![super(self), paste: sender];
        }

        // Keep the normal text editing actions, without WebKit's alternative
        // "Save", sharing-service or system-browser actions.
        #[unsafe(method(willOpenMenu:withEvent:))]
        fn filter_context(&self, menu: &NSMenu, _: *mut NSEvent) {
            let allowed = [sel!(copy:), sel!(cut:), sel!(paste:), sel!(selectAll:)];
            let items = menu.itemArray();
            for i in 0..items.count() {
                let item = items.objectAtIndex(i);
                if !item.action().is_some_and(|a| allowed.contains(&a)) {
                    menu.removeItem(&item);
                }
            }
        }
    }
);

pub(super) fn create(
    mtm: MainThreadMarker,
    frame: NSRect,
    config: &WKWebViewConfiguration,
) -> Retained<WKWebView> {
    // SAFETY: NSRect and the configuration follow initWithFrame:configuration:.
    let page: Retained<CairnPage> =
        unsafe { msg_send![CairnPage::alloc(mtm), initWithFrame: frame, configuration: config] };
    page.unregisterDraggedTypes();
    page.into_super()
}
