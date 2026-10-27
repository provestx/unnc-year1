"use client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
const NavigationContext = createContext({
  mark: (() => {}) as (token: string, pending: boolean) => void,
  blocked: (): boolean => false,
});
// Only uncertain short-form writes block internal navigation. Draft discard
// still uses the existing leave guard. No data, credentials or receipts stored.
export function ShortFormNavigationProvider({
  children,
}: {
  children: ReactNode;
}) {
  const tokens = useRef(new Set<string>());
  const value = useMemo(
    () => ({
      mark: (token: string, pending: boolean) => {
        if (pending) tokens.current.add(token);
        else tokens.current.delete(token);
      },
      blocked: () => tokens.current.size > 0,
    }),
    [],
  );
  return (
    <NavigationContext.Provider value={value}>
      {children}
    </NavigationContext.Provider>
  );
}
export const useShortFormNavigation = () => useContext(NavigationContext);
export function useShortFormPending(token: string) {
  const navigation = useShortFormNavigation();
  useEffect(() => () => navigation.mark(token, false), [navigation, token]);
  return (pending: boolean) => navigation.mark(token, pending);
}
