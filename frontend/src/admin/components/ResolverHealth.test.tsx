import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import type { ResolverRow } from "../lib/api";
import { RESOLVERS } from "../test/fixtures";
import { ResolverHealth } from "./ResolverHealth";

test("five rows with visitors and lookups, a coloured success rate, the top failure and the last failure", () => {
  render(<ResolverHealth data={RESOLVERS} failed={false} />);
  const region = screen.getByRole("region", { name: "Last 24 hours" });
  expect(within(region).getByText("Each visitor counted once a day. Resolver errors mean the service we use failed, not the visitor's link")).toBeInTheDocument();
  const rows = within(region).getAllByRole("listitem");
  expect(rows).toHaveLength(5);
  expect(within(rows[0]).getByText("X (Twitter)")).toBeInTheDocument();
  expect(within(rows[0]).getByText("65 visitors, 574 lookups, Deleted or missing for 3, last failed 12 min ago")).toBeInTheDocument();
  expect(within(rows[0]).getByText("94%")).toHaveStyle({ color: "#30d158" });
  expect(within(rows[1]).getByText("TikTok")).toBeInTheDocument();
  expect(within(rows[1]).getByText("89%")).toHaveStyle({ color: "#ffd60a" });
  expect(within(rows[2]).getByText("10 visitors, 46 lookups, No video in the post for 1, last failed 3 h ago")).toBeInTheDocument();
  expect(within(rows[3]).getByText("67%")).toHaveStyle({ color: "#ff453a" });
  expect(within(rows[3]).getByText("9 visitors, 101 lookups, Private or restricted for 2, last failed just now")).toBeInTheDocument();
  expect(within(rows[4]).getByText("Facebook")).toBeInTheDocument();
  expect(within(rows[4]).getByText("0 visitors, 0 lookups")).toBeInTheDocument();
  expect(within(rows[4]).getByText("No lookups")).toBeInTheDocument();
  expect(within(rows[4]).queryByText(/%$/)).not.toBeInTheDocument();
});

test("a row keeps each number with its unit and wraps only between clauses", () => {
  render(<ResolverHealth data={RESOLVERS} failed={false} />);
  const rows = screen.getAllByRole("listitem");
  const line = within(rows[0]).getByText("65 visitors, 574 lookups, Deleted or missing for 3, last failed 12 min ago");
  // getByText and toHaveTextContent read U+00A0 as a space, so this checks the raw text.
  expect(line.textContent).toBe("65\u00a0visitors, 574\u00a0lookups, Deleted or missing for\u00a03, last failed 12\u00a0min\u00a0ago");
});

test("one visitor and one lookup read in the singular", () => {
  const none = (platform: string): ResolverRow => ({ platform, fetches: 0, worked_visitors: 0, failed_visitors: 0, top_failure: null, last_failure_min_ago: null });
  const twitter: ResolverRow = { platform: "twitter", fetches: 1, worked_visitors: 1, failed_visitors: 0, top_failure: null, last_failure_min_ago: null };
  render(<ResolverHealth data={{ platforms: [twitter, ...["tiktok", "reddit", "instagram", "facebook"].map(none)] }} failed={false} />);
  const rows = screen.getAllByRole("listitem");
  expect(within(rows[0]).getByText("1 visitor, 1 lookup")).toBeInTheDocument();
  expect(within(rows[0]).getByText("100%")).toBeInTheDocument();
});

test("says Loading before data and Could not load resolver health after a failure", () => {
  const { rerender } = render(<ResolverHealth data={null} failed={false} />);
  expect(screen.getByText("Loading")).toBeInTheDocument();
  rerender(<ResolverHealth data={null} failed />);
  expect(screen.getByText("Could not load resolver health")).toBeInTheDocument();
  expect(screen.queryByText("Loading")).not.toBeInTheDocument();
});
