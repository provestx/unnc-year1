"use client";

import type { ComponentProps } from "react";
import { Input } from "@/components/ui/input";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";

export function DebouncedSearchInput({
  value,
  onCommit,
  delay = 250,
  ...props
}: Omit<ComponentProps<typeof Input>, "onChange" | "value"> & {
  value: string;
  onCommit: (value: string) => void;
  delay?: number;
}) {
  const search = useDebouncedSearch(value, onCommit, delay);
  return <Input {...props} {...search} />;
}
