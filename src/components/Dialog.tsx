import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { activeWithin, useRootNode } from "../RootContext";
import { useSeen } from "../useSeen";

interface DialogProps {
  title: ReactNode;
  children: ReactNode;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}

/**
 * A question over the whole app, which Escape and a press beside it put away.
 *
 * While it is open nothing else on the page can be used, which in a notebook is
 * all of Jupyter. So it is only there while the app can be seen. If the app is
 * scrolled off, folded away or behind another tab, the question waits, and one
 * that was open is asked again when the app is back.
 */
export function Dialog(props: DialogProps) {
  return useInView() ? <OpenDialog {...props} /> : null;
}

/** Whether any of the app is in view, which a page of its own always is. */
function useInView(): boolean {
  const root = useRootNode();
  const [inView, setInView] = useState(root instanceof Document);
  useEffect(() => {
    const app = root.querySelector(".app");
    if (root instanceof Document || app === null) return;
    const observer = new IntersectionObserver((told) => setInView(told.at(-1)!.isIntersecting));
    observer.observe(app);
    return () => observer.disconnect();
  }, [root]);
  return inView;
}

function OpenDialog({ title, children, onSubmit, onClose }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const root = useRootNode();
  const seen = useSeen(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog?.showModal) return dialog?.setAttribute("open", "");
    // Just taken off the page, before the observer has said so. It would throw.
    if (!dialog.isConnected) return;
    dialog.showModal();
    return () => {
      // Taken off the page while it is open, it wouldn't give the focus back.
      dialog.close();
      // What had it can be gone, or take it no more. Then it is still in here, and
      // embedded the keys would go to the host's page.
      if (dialog.contains(activeWithin(root)))
        root.querySelector<HTMLElement>(".app")?.focus({ preventScroll: true });
    };
  }, [root]);

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      // Strict mode closes it and opens it again, and hears of the closing after that.
      onClose={(e) => !e.currentTarget.open && onClose()}
      // One that waited while the page was busy was meant for what was there before.
      onClick={(e) => e.target === e.currentTarget && seen(e) && onClose()}
    >
      <form
        className="dialog-body"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit?.(e);
        }}
      >
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        {children}
      </form>
    </dialog>
  );
}
