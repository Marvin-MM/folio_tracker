// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { BrandLogo, BrandMark } from "@/components/brand-mark";
import { BlueprintPicker } from "@/components/landing/blueprint-picker";
import { WorkflowTour } from "@/components/landing/feature-art";
import { FilamentCanopy, OrbitSculpture } from "@/components/landing/landing-art";
import { PandaShowcase } from "@/components/landing/panda-showcase";
import { WorkspacePreview } from "@/components/landing/workspace-preview";

afterEach(cleanup);

describe("landing interactive preview and artwork", () => {
  it("keeps the completion chart and next reminder in sync, including an empty day", () => {
    render(<WorkspacePreview />);
    const chart = () => screen.getByLabelText(/Completed tasks this week/);
    expect(chart().getAttribute("aria-label")).toContain("Sun 1");
    fireEvent.click(screen.getByLabelText(/Review the first draft/));
    expect(chart().getAttribute("aria-label")).toContain("Sun 2");
    expect(
      screen.getByText("Next reminder").querySelector("b")?.textContent,
    ).toBe("Plan tomorrow");
    fireEvent.click(screen.getByLabelText(/Plan tomorrow/));
    expect(screen.getByText("No pending reminders")).toBeTruthy();
  });

  it("preserves habit check-ins and acknowledgements while visiting other views", () => {
    render(<WorkspacePreview />);
    const navigation = within(screen.getByLabelText("Preview views"));
    const go = (name: string) => fireEvent.click(navigation.getByText(name));
    const checkIn = () => screen.getByLabelText("Read a chapter, Wed");
    go("Habits");
    expect(checkIn().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(checkIn());
    go("Circle");
    fireEvent.click(screen.getByText("Acknowledge check-in"));
    go("Today");
    go("Habits");
    expect(checkIn().getAttribute("aria-pressed")).toBe("true");
    go("Circle");
    expect(screen.getByText("Acknowledged").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("renders accessible workflow tour, blueprint picker, and zero-raster SVG landing art", () => {
    const { container } = render(
      <>
        <FilamentCanopy />
        <WorkflowTour />
        <BlueprintPicker />
        <OrbitSculpture />
      </>
    );

    expect(container.querySelectorAll("img").length).toBe(0);
    expect(container.querySelectorAll("svg").length).toBeGreaterThanOrEqual(2);

    const techRadio = screen.getByRole("radio", { name: /Tech/i }) as HTMLInputElement;
    fireEvent.click(techRadio);
    expect(techRadio.checked).toBe(true);

    const routineRadio = screen.getByRole("radio", {
      name: /Build the routine/i,
    }) as HTMLInputElement;
    fireEvent.click(routineRadio);
    expect(routineRadio.checked).toBe(true);
  });

  it("drives interactive Panda showcase across Auto Mode, Review Mode, Analytics, Blueprints, and Plan", () => {
    render(<PandaShowcase />);

    // Auto Mode default renders clean read-only HABITS LOGGED receipt with Undo
    expect(screen.getByText("HABITS LOGGED")).toBeTruthy();
    expect(screen.getByText("Auto-applied")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    expect(screen.getByText("Habit check-in undone")).toBeTruthy();

    // Switch to Review Mode -> interactive Done/Missed/Skipped pickers, then approve
    fireEvent.click(screen.getByRole("button", { name: /Review Mode/i }));
    expect(screen.getByText("HABIT CHECK-IN · REVIEW")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Approve selected \(2\)/i }));
    expect(screen.getByText("HABITS LOGGED")).toBeTruthy();

    // Switch to Visual Analytics -> verified dashboard KPIs + Donut SVG
    fireEvent.click(screen.getByRole("tab", { name: /Visual analytics/i }));
    expect(screen.getByText("WORKSPACE DASHBOARD")).toBeTruthy();
    expect(screen.getByLabelText(/15 habit check-ins/i)).toBeTruthy();

    // Switch to Private Blueprint -> Private Draft lock + Secret Scanner
    fireEvent.click(screen.getByRole("tab", { name: /Private blueprint/i }));
    expect(screen.getByText("OPERATION DRAFT · REVIEW")).toBeTruthy();
    expect(screen.getAllByText(/Private Draft/i).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: /Save as Private Draft/i }));
    expect(screen.getAllByText(/Secret Scanner passed/i).length).toBeGreaterThanOrEqual(1);

    // Switch to Workspace Plan -> selective checkboxes in Review Mode
    fireEvent.click(screen.getByRole("tab", { name: /Workspace plan/i }));
    expect(screen.getByText("WORKSPACE PLAN · REVIEW")).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Schedule 09:00 reminder/i));
    expect(screen.getByRole("button", { name: /Approve selected \(2\)/i })).toBeTruthy();
  });

  it("renders BrandLogo and BrandMark light/dark pairs with explicit dimensions and accessible labels", () => {
    const { container } = render(
      <>
        <BrandLogo height={24} />
        <BrandLogo height={24} decorative />
        <BrandMark size={32} />
      </>
    );
    expect(screen.getAllByText("Folio")).toHaveLength(1);
    const imgs = Array.from(container.querySelectorAll("img"));
    expect(imgs).toHaveLength(6);
    for (const img of imgs) {
      expect(Number(img.getAttribute("width"))).toBeGreaterThan(0);
      expect(Number(img.getAttribute("height"))).toBeGreaterThan(0);
    }
  });
});
