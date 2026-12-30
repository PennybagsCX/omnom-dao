"use client";

/**
 * ReferendumQuestionPicker — scroll-snap question picker for the multi-question
 * referendum hub.
 *
 * Reference: Open UI 1946922286, "District Weekend Pick Card Scroll Snap
 * Selection Interaction" (guides/references/1946922286/DESIGN.md). The
 * pattern: a picker where the item nearest the focal centre is the only one
 * expanded, everything else collapses and dims, and movement is tied to the
 * scroll position rather than to a separate animation clock.
 *
 * Why here: the vote hub stacks every referendum question on one page. The
 * existing `referendum-progress-toast.tsx` note already states the failure
 * mode — "three ballots on one page, voters can finish one and never scroll
 * to the rest". A picker strip at the top of the hub gives every question a
 * named, reachable target, and marks which ones the wallet has already voted.
 *
 * Triggers: tap a chip, ArrowLeft / ArrowRight (or Home / End) with focus in
 * the strip, or scroll the strip on a touch device (native snap).
 * Anchored: the question sections themselves — the picker never re-orders or
 * hides them, it only scrolls to them. The active chip tracks whichever
 * question is nearest the viewport centre (a scroll listener, no timer).
 * Settles: instant scroll jump, or smooth when motion is allowed. With
 * `prefers-reduced-motion: reduce` the strip still works but the page jump
 * is instant and the active chip change is a colour swap with no transition.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

export interface ReferendumQuestionPickerItem {
  /** Proposal id — also the anchor id suffix (`ref-q-<id>`). */
  id: string;
  /** Short label shown on the chip (e.g. "1", or the question's short name). */
  label: string;
  /** Full question text for the chip's accessible name / title. */
  title: string;
  /** True when this wallet already has a ballot on the question. */
  voted: boolean;
}

interface ReferendumQuestionPickerProps {
  items: ReferendumQuestionPickerItem[];
  /** Called with the question id the picker settles on. */
  onSelect?: (id: string) => void;
  className?: string;
}

/** The element id of a question's section in the hub. */
function anchorId(id: string) {
  return `ref-q-${id}`;
}

export function ReferendumQuestionPicker({
  items,
  onSelect,
  className,
}: ReferendumQuestionPickerProps) {
  const [activeId, setActiveId] = useState<string | null>(items[0]?.id ?? null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  // Reduced motion is a live preference on the device, not a load-time fact.
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReducedMotion(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  const scrollToQuestion = useCallback(
    (id: string) => {
      const el = document.getElementById(anchorId(id));
      if (!el) return;
      el.scrollIntoView({
        behavior: reducedMotion ? "auto" : "smooth",
        block: "start",
      });
      // Move focus to the question heading so keyboard and screen-reader
      // users land where the sighted user did. The heading is focusable via
      // tabIndex=-1, set below.
      el.focus({ preventScroll: true });
      setActiveId(id);
      onSelect?.(id);
    },
    [onSelect, reducedMotion],
  );

  const move = useCallback(
    (delta: number) => {
      const idx = items.findIndex((it) => it.id === activeId);
      const next = Math.min(Math.max(idx + delta, 0), items.length - 1);
      const target = items[next];
      if (!target) return;
      scrollToQuestion(target.id);
    },
    [activeId, items, scrollToQuestion],
  );

  // Track the question nearest the viewport centre while the page scrolls,
  // so the chip follows the reader instead of only leading them. Passive
  // listener, rAF-throttled — no per-scroll layout reads beyond the anchors.
  useEffect(() => {
    if (items.length < 2) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const centre = window.innerHeight / 2;
        let best: { id: string; dist: number } | null = null;
        for (const it of items) {
          const el = document.getElementById(anchorId(it.id));
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const dist = Math.abs((r.top + r.bottom) / 2 - centre);
          if (!best || dist < best.dist) best = { id: it.id, dist };
        }
        if (best) setActiveId(best.id);
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [items]);

  // Keep the active chip visible inside the strip when it changes by scroll
  // or keyboard — scrollIntoView on the chip with block: "nearest" so the
  // strip slides horizontally without moving the page.
  useEffect(() => {
    if (!activeId) return;
    const chip = chipRefs.current.get(activeId);
    const strip = stripRef.current;
    if (!chip || !strip) return;
    // Scroll ONLY the strip horizontally. Never chip.scrollIntoView(): the chip
    // lives in the page flow, so scrollIntoView's block:"nearest" drags the whole
    // page back to the strip and cancels the jump to the question (observed
    // 2026-12-30: click Q2 set aria-selected but scrollY returned to 723 with the
    // question at 2891). Scroll the strip's own scrollLeft instead.
    const stripRect = strip.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const target = Math.max(0,
      strip.scrollLeft + (chipRect.left - stripRect.left)
      - (stripRect.width - chipRect.width) / 2);
    // jsdom has no Element.scrollTo; fall back to setting scrollLeft directly so
    // the component still mounts in tests.
    if (typeof strip.scrollTo === "function") {
      strip.scrollTo({ left: target, behavior: reducedMotion ? "auto" : "smooth" });
    } else {
      strip.scrollLeft = target;
    }
  }, [activeId, reducedMotion]);

  if (items.length < 2) return null;

  const activeIdx = Math.max(
    0,
    items.findIndex((it) => it.id === activeId),
  );
  const votedCount = items.filter((it) => it.voted).length;

  return (
    <nav
      aria-label="Referendum questions"
      className={cn(
        "mx-auto w-full max-w-3xl rounded-xl border border-border bg-bg-surface/60 p-3 backdrop-blur-sm",
        className,
      )}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-xs font-medium uppercase tracking-widest text-text-dim">
          {items.length} questions · one window
        </span>
        <span className="text-xs font-medium text-text-dim">
          {votedCount === items.length ? (
            <span className="text-gold">All {items.length} voted</span>
          ) : (
            <>
              <span className="text-gold">{votedCount}</span> of {items.length} voted
            </>
          )}
        </span>
      </div>

      <div
        ref={stripRef}
        role="tablist"
        aria-orientation="horizontal"
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowDown") {
            e.preventDefault();
            move(1);
          } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
            e.preventDefault();
            move(-1);
          } else if (e.key === "Home") {
            e.preventDefault();
            const first = items[0];
            if (first) scrollToQuestion(first.id);
          } else if (e.key === "End") {
            e.preventDefault();
            const last = items[items.length - 1];
            if (last) scrollToQuestion(last.id);
          }
        }}
        className="flex snap-x snap-mandatory gap-2 overflow-x-auto px-1 pb-1 sm:[&>[role=tab]]:flex-1"
      >
        {items.map((it, i) => {
          const active = it.id === activeId;
          return (
            <button
              key={it.id}
              ref={(node) => {
                if (node) chipRefs.current.set(it.id, node);
                else chipRefs.current.delete(it.id);
              }}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={anchorId(it.id)}
              aria-label={`Question ${i + 1}: ${it.title}${it.voted ? " — voted" : " — not voted yet"}`}
              title={it.title}
              tabIndex={active ? 0 : -1}
              onClick={() => scrollToQuestion(it.id)}
              className={cn(
                "group flex shrink-0 snap-center flex-col items-center justify-center gap-0.5 rounded-lg border px-3 py-2 text-center transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                reducedMotion ? "transition-none" : "transition-colors",
                active
                  ? "border-gold/60 bg-gold/10 text-gold"
                  : "border-border bg-bg-elevated/40 text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              <span className="font-mono text-[11px] font-semibold uppercase tracking-widest">
                Q{i + 1}
              </span>
              <span className="flex items-center gap-1.5 text-xs font-medium">
                <span
                  aria-hidden
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    it.voted ? "bg-success" : "bg-text-dim/40",
                  )}
                />
                {it.voted ? "Voted" : "Not voted"}
              </span>
            </button>
          );
        })}
      </div>

      <span className="sr-only" aria-live="polite">
        Question {activeIdx + 1} of {items.length} in view
      </span>
    </nav>
  );
}
