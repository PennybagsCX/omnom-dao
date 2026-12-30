// @vitest-environment jsdom
import React from "react";
import "@/__tests__/setup";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

import { ReferendumQuestionPicker } from "@/components/vote/referendum-question-picker";

/**
 * ReferendumQuestionPicker — the scroll-snap question strip on the referendum
 * hub. These tests pin the behaviour the Open UI reference (1946922286) asks
 * for: the picked item is the anchored one, keyboard moves the picker, and
 * reduced motion drops the smooth scroll while keeping the picker usable.
 */

const ITEMS = [
  { id: "p1", label: "Q1", title: "Rulebook: quorum default", voted: false },
  { id: "p2", label: "Q2", title: "Rulebook: proposal threshold", voted: true },
  { id: "p3", label: "Q3", title: "Rulebook: appeal window", voted: false },
];

interface ScrollCall {
  id: string;
  behavior: string;
}

let scrollCalls: ScrollCall[] = [];

/** jsdom has no matchMedia; give the component a controllable one. */
function stubMatchMedia(reduce: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduce && query.includes("reduce"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  stubMatchMedia(false);
  scrollCalls = [];
  Element.prototype.scrollIntoView = vi.fn(function (this: Element, opts?: ScrollIntoViewOptions) {
    scrollCalls.push({ id: (this as HTMLElement).id ?? "", behavior: opts?.behavior ?? "auto" });
  });
  for (const it of ITEMS) {
    const anchor = document.createElement("section");
    anchor.id = `ref-q-${it.id}`;
    document.body.appendChild(anchor);
  }
});

describe("ReferendumQuestionPicker", () => {
  it("renders one chip per question with the voted state", () => {
    render(<ReferendumQuestionPicker items={ITEMS} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(screen.getByText(/3 questions · one window/)).toBeTruthy();
    expect(screen.getByText(/of 3 voted/)).toBeTruthy();
    expect(tabs[1]!.getAttribute("aria-label")).toContain("voted");
    expect(tabs[0]!.getAttribute("aria-label")).toContain("not voted yet");
  });

  it("does not render for a single question (nothing to pick between)", () => {
    const { container } = render(<ReferendumQuestionPicker items={[ITEMS[0]!]} />);
    expect(container.querySelector("nav")).toBeNull();
  });

  it("a tap on a chip scrolls that question's anchor into view and marks it active", () => {
    const onSelect = vi.fn();
    render(<ReferendumQuestionPicker items={ITEMS} onSelect={onSelect} />);
    const tabs = screen.getAllByRole("tab");
    fireEvent.click(tabs[2]!);
    expect(onSelect).toHaveBeenCalledWith("p3");
    expect(scrollCalls.some((c) => c.id === "ref-q-p3")).toBe(true);
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
  });

  it("ArrowRight moves to the next question, ArrowLeft back, Home/End to the ends", () => {
    const onSelect = vi.fn();
    render(<ReferendumQuestionPicker items={ITEMS} onSelect={onSelect} />);
    const strip = screen.getByRole("tablist");
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith("p2");
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith("p3");
    // At the end, further ArrowRight stays put (no throw, no out-of-range).
    fireEvent.keyDown(strip, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith("p3");
    fireEvent.keyDown(strip, { key: "ArrowLeft" });
    expect(onSelect).toHaveBeenLastCalledWith("p2");
    fireEvent.keyDown(strip, { key: "Home" });
    expect(onSelect).toHaveBeenLastCalledWith("p1");
    fireEvent.keyDown(strip, { key: "End" });
    expect(onSelect).toHaveBeenLastCalledWith("p3");
  });

  it("reduced motion: the jump is instant (behavior auto), not smooth", () => {
    stubMatchMedia(true);
    render(<ReferendumQuestionPicker items={ITEMS} />);
    const tabs = screen.getAllByRole("tab");
    scrollCalls = [];
    fireEvent.click(tabs[1]!);
    expect(scrollCalls.length).toBeGreaterThan(0);
    expect(scrollCalls.every((c) => c.behavior === "auto")).toBe(true);
  });

  it("full motion: the jump is smooth", () => {
    render(<ReferendumQuestionPicker items={ITEMS} />);
    const tabs = screen.getAllByRole("tab");
    scrollCalls = [];
    fireEvent.click(tabs[1]!);
    expect(scrollCalls.some((c) => c.behavior === "smooth")).toBe(true);
  });

  it("sets aria-selected on exactly one chip at a time", () => {
    render(<ReferendumQuestionPicker items={ITEMS} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.filter((t) => t.getAttribute("aria-selected") === "true")).toHaveLength(1);
    fireEvent.click(tabs[1]!);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(tabs.filter((t) => t.getAttribute("aria-selected") === "true")).toHaveLength(1);
  });

  it("shows the all-voted state when every question has a ballot", () => {
    const all = ITEMS.map((it) => ({ ...it, voted: true }));
    render(<ReferendumQuestionPicker items={all} />);
    expect(screen.getByText(/All 3 voted/)).toBeTruthy();
  });
});
