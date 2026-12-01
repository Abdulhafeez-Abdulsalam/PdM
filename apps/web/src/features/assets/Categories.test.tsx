import { createMockBackend } from "@pdm/mock-data";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { formatNumber } from "../../shared/format";
import { usePreferences } from "../../shared/preferences";
import { TEST_SEED, TEST_START, renderApp } from "../../test/render-app";

beforeEach(() => {
  usePreferences.setState({ role: "reliability_engineer", theme: "light", units: "si" });
});

const probe = () => createMockBackend({ seed: TEST_SEED, startTime: TEST_START, realNow: () => TEST_START });

describe("asset categories", () => {
  it("splits the registry into oil & gas, gas-to-power and solar", async () => {
    const user = userEvent.setup();
    const solar = probe()
      .request("assets.categories", {})
      .items.find((c) => c.businessLine === "solar")!;
    const { router } = renderApp("/assets");
    const group = await screen.findByRole("group", { name: "Categories" });
    const chip = await within(group).findByRole("button", { name: `Solar (${formatNumber(solar.assetCount)})` });
    expect(within(group).getByRole("button", { name: /^All/ })).toHaveAttribute("aria-pressed", "true");

    await user.click(chip);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ category: "solar" }));
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("heading", { name: `${solar.assetCount} assets` })).toBeInTheDocument();
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    for (const row of rows) expect(row).toHaveTextContent("Solar");
  });

  it("lists every category's sites, and links each one to its assets", async () => {
    const user = userEvent.setup();
    const all = probe().request("assets.categories", {});
    const { router } = renderApp("/assets/categories");
    for (const c of all.items) {
      const name = { oil_gas: "Oil & gas", gas_to_power: "Gas-to-power", solar: "Solar" }[c.businessLine];
      const table = await screen.findByRole("table", { name: `${name} sites` });
      expect(within(table).getAllByRole("row").slice(1)).toHaveLength(c.sites.length);
      for (const s of c.sites) expect(within(table).getByRole("rowheader", { name: new RegExp(s.siteName) })).toBeInTheDocument();
    }

    const site = all.items[0]!.sites[0]!;
    await user.click(screen.getByRole("link", { name: `${site.assetCount} assets at ${site.siteName}` }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/assets"));
    expect(router.state.location.search).toMatchObject({ scope: site.siteId, category: "oil_gas" });
    expect(await screen.findByRole("heading", { name: `${site.assetCount} assets` })).toBeInTheDocument();
  });

  it("follows the scope: a single site empties the other two categories", async () => {
    renderApp("/assets/categories?scope=CBC");
    expect(await screen.findByText("No oil & gas assets in this scope.")).toBeInTheDocument();
    expect(screen.getByText("No solar assets in this scope.")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Gas-to-power sites" })).toHaveTextContent("Coastal Bend CCGT");
  });
});
