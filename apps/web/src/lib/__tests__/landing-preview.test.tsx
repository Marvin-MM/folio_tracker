// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { BlueprintPicker } from "@/components/landing/blueprint-picker";
import { WorkflowTour } from "@/components/landing/feature-art";
import { FilamentCanopy, OrbitSculpture } from "@/components/landing/landing-art";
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
});
