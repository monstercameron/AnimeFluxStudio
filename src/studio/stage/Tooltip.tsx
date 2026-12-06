import React, { useEffect, useRef } from 'react';

/**
 * One tooltip for the whole studio. Any element with `data-tip` gets it on hover (after a beat)
 * or on keyboard focus; `data-key` adds the shortcut as key caps. It is placed in the top layer,
 * so it is never clipped by a scrolling panel and shows above dialogs, and it is kept inside the
 * window at the edges.
 *
 *   <button data-tip="Next cut" data-key="Shift →">
 */
export const TooltipLayer: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    tip.setAttribute('popover', 'manual');
    const canPop = typeof tip.showPopover === 'function';
    let timer = 0;
    let current: HTMLElement | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      current = null;
      if (canPop && tip.matches(':popover-open')) tip.hidePopover();
      tip.dataset.on = 'false';
    };

    const show = (el: HTMLElement) => {
      const text = el.dataset.tip;
      if (!text || !el.isConnected || el.dataset.open === 'true') return;
      tip.replaceChildren();
      const name = document.createElement('span');
      name.textContent = text;
      tip.append(name);
      for (const key of (el.dataset.key ?? '').split(' ').filter(Boolean)) {
        const cap = document.createElement('kbd');
        cap.textContent = key;
        tip.append(cap);
      }
      if (canPop) {
        if (tip.matches(':popover-open')) tip.hidePopover();
        tip.showPopover(); // re-entering the top layer puts it above an open dialog
      }
      tip.dataset.on = 'true';

      const r = el.getBoundingClientRect();
      const t = tip.getBoundingClientRect();
      const gap = 8;
      const wanted = el.dataset.tipSide ?? 'top';
      const above = wanted === 'top' ? r.top - t.height - gap >= 4 : false;
      const top = above ? r.top - t.height - gap : Math.min(window.innerHeight - t.height - 4, r.bottom + gap);
      const left = Math.max(6, Math.min(window.innerWidth - t.width - 6, r.left + r.width / 2 - t.width / 2));
      tip.style.top = `${Math.round(top)}px`;
      tip.style.left = `${Math.round(left)}px`;
    };

    const target = (e: Event) => (e.target instanceof Element ? (e.target.closest('[data-tip]') as HTMLElement | null) : null);

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = target(e);
      if (el === current) return;
      hide();
      if (!el) return;
      current = el;
      timer = window.setTimeout(() => show(el), 420);
    };
    const onFocus = (e: FocusEvent) => {
      const el = target(e);
      if (!el || !el.matches(':focus-visible')) return;
      hide();
      current = el;
      show(el);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };

    document.addEventListener('pointerover', onOver);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      hide();
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  return <div ref={ref} className="tooltip" role="tooltip" data-on="false" />;
};
