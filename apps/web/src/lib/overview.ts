import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { fetchOverview } from "./api.server";

export const getOverview = createServerFn({ method: "GET" }).handler(() => fetchOverview());

export const overviewQuery = queryOptions({
  queryKey: ["studio", "overview"],
  queryFn: () => getOverview(),
  refetchInterval: 10_000,
});
