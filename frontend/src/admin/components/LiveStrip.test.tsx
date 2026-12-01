import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { wholeText } from "../test/text";
import { LiveStrip } from "./LiveStrip";

test("reads the live numbers; resolver errors at 0 are neutral; the status pill links to the site page", () => {
  render(<LiveStrip live={{ active_now: 6, fetches_last_hour: 27, upstream_visitors_last_hour: 0 }} maintenance={{ on: false, forced_by_env: false }} onGoToSite={() => {}} />);
  expect(screen.getByText(wholeText("6 on the site now"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("27 fetches in the last hour"))).toBeInTheDocument();
  const errors = screen.getByText(wholeText("0 hit a resolver error in the last hour"));
  expect(errors.className).not.toContain("bg-warning-dim");
  expect(screen.getByRole("link", { name: "Site is live" })).toHaveAttribute("href", "?page=site");
});

test("nobody on the site: gray dot and no ping; errors above 0: warning tint; maintenance on goes to the site page", async () => {
  const onGoToSite = vi.fn();
  const { container } = render(<LiveStrip live={{ active_now: 0, fetches_last_hour: 3, upstream_visitors_last_hour: 2 }} maintenance={{ on: true, forced_by_env: false }} onGoToSite={onGoToSite} />);
  expect(container.querySelector(".motion-safe\\:animate-ping")).toBeNull();
  expect(container.querySelector(".bg-text-muted")).not.toBeNull();
  expect(screen.getByText(wholeText("2 hit a resolver error in the last hour")).className).toContain("bg-warning-dim");
  const link = screen.getByRole("link", { name: "Maintenance is on" });
  expect(link.className).toContain("bg-warning-dim");
  await userEvent.click(link);
  expect(onGoToSite).toHaveBeenCalledTimes(1);
});

test("someone on the site shows the ping ring; an unknown maintenance state shows no status pill", () => {
  const { container } = render(<LiveStrip live={{ active_now: 1, fetches_last_hour: 0, upstream_visitors_last_hour: 0 }} maintenance={null} onGoToSite={() => {}} />);
  expect(container.querySelector(".motion-safe\\:animate-ping")).not.toBeNull();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

test("one of each reads in the singular; none and many read in the plural", () => {
  const { rerender } = render(<LiveStrip live={{ active_now: 1, fetches_last_hour: 1, upstream_visitors_last_hour: 1 }} maintenance={null} onGoToSite={() => {}} />);
  expect(screen.getByText(wholeText("1 on the site now"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("1 fetch in the last hour"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("1 hit a resolver error in the last hour"))).toBeInTheDocument();
  rerender(<LiveStrip live={{ active_now: 0, fetches_last_hour: 0, upstream_visitors_last_hour: 0 }} maintenance={null} onGoToSite={() => {}} />);
  expect(screen.getByText(wholeText("0 on the site now"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("0 fetches in the last hour"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("0 hit a resolver error in the last hour"))).toBeInTheDocument();
  rerender(<LiveStrip live={{ active_now: 1204, fetches_last_hour: 2, upstream_visitors_last_hour: 1500 }} maintenance={null} onGoToSite={() => {}} />);
  expect(screen.getByText(wholeText("1,204 on the site now"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("2 fetches in the last hour"))).toBeInTheDocument();
  expect(screen.getByText(wholeText("1,500 hit a resolver error in the last hour"))).toBeInTheDocument();
});
