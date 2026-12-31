//! The tab strip is drawn by WebKit. Let AppKit handle its empty space so
//! dragging a window works even while the web process is busy.
use super::*;

// SAFETY: NSView is main-thread-only. The selectors match AppKit's event
// methods. The original mouse-down event stays in the AppKit event loop.
define_class!(
    #[unsafe(super(NSView, NSResponder, NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Cell<Option<NSPoint>>]
    struct CairnTitleSpace;

    impl CairnTitleSpace {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _: Option<&NSEvent>) -> bool { true }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            self.ivars().set(None);
            if let Some(window) = self.window() {
                if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
                    return;
                }
                if event.clickCount() == 2 {
                    window.performZoom(None);
                } else {
                    self.ivars().set(Some(event.locationInWindow()));
                    window.performWindowDragWithEvent(event);
                }
            }
        }

        // The Window Server normally consumes a drag. Some input sources
        // instead deliver the remaining drag events directly to this view.
        #[unsafe(method(mouseDragged:))]
        fn mouse_dragged(&self, event: &NSEvent) {
            let (Some(window), Some(anchor)) = (self.window(), self.ivars().get()) else {
                return;
            };
            let point = window.convertPointToScreen(event.locationInWindow());
            let frame = NSRect::new(
                NSPoint::new(point.x - anchor.x, point.y - anchor.y),
                window.frame().size,
            );
            let visible = window.constrainFrameRect_toScreen(frame, None);
            window.setFrameOrigin(visible.origin);
        }

        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, _: &NSEvent) { self.ivars().set(None); }
    }
);

fn drag_view(parent: &NSView, frame: NSRect, stretch: bool) -> Retained<NSView> {
    let allocated = CairnTitleSpace::alloc(parent.mtm()).set_ivars(Cell::new(None));
    // SAFETY: NSView's designated initializer follows ivar initialization.
    let view: Retained<CairnTitleSpace> =
        unsafe { msg_send![super(allocated), initWithFrame: frame] };
    let mask = if stretch {
        NSAutoresizingMaskOptions::ViewWidthSizable
    } else {
        NSAutoresizingMaskOptions::ViewMaxXMargin
    };
    view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewMinYMargin | mask);
    parent.addSubview(&view);
    view.into_super()
}

pub(super) fn install(root: &NSView) -> Retained<NSView> {
    let size = root.bounds().size;
    // Leave the traffic lights and every tab and button hit target alone.
    let rect = |x: f64, width: f64, h: f64| {
        NSRect::new(NSPoint::new(x, size.height - h), NSSize::new(width, h))
    };
    drag_view(root, rect(65., 17., 38.), false);
    drag_view(root, rect(82., size.width - 82., 4.), true);
    drag_view(root, rect(size.width - 145., 72., 38.), true)
}

impl Delegate {
    pub(super) fn title_region(&self, value: &str) {
        let Ok([left, trailing]) = serde_json::from_str::<[f64; 2]>(value) else {
            return;
        };
        let bounds = self.shell().bounds().size;
        // Only a horizontal interval of the top 38 points can be draggable.
        let start = left.ceil().max(82.);
        let end = (bounds.width - trailing.ceil().max(67.)).max(start);
        if start >= bounds.width {
            return;
        }
        if let Some(space) = self.ivars().title_space.get() {
            space.setFrame(NSRect::new(
                NSPoint::new(start, bounds.height - 38.),
                NSSize::new(end - start, 38.),
            ));
        }
    }
}
