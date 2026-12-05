/**
 * Connectivity via NetInfo. `isConnected` treats null (unknown) as connected so the app never blocks on it.
 */
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export interface NetworkState {
  isConnected: boolean;
  isInternetReachable: boolean | null;
}

const DEFAULT_STATE: NetworkState = { isConnected: true, isInternetReachable: null };
const NetworkContext = createContext<NetworkState>(DEFAULT_STATE);

export function toNetworkState(s: Pick<NetInfoState, 'isConnected' | 'isInternetReachable'>): NetworkState {
  return {
    isConnected: s.isConnected !== false,
    isInternetReachable: s.isInternetReachable ?? null,
  };
}

/** Pass `value` (tests) to pin the state. */
export function NetworkProvider({ children, value }: { children: ReactNode; value?: Partial<NetworkState> }) {
  const [state, setState] = useState<NetworkState>(DEFAULT_STATE);
  const injected = value !== undefined;
  useEffect(() => {
    if (injected) return;
    const unsub = NetInfo.addEventListener((s) => setState(toNetworkState(s)));
    return () => unsub();
  }, [injected]);
  const effective = useMemo(
    () => (injected ? { ...DEFAULT_STATE, ...value } : state),
    [injected, value, state]
  );
  return <NetworkContext.Provider value={effective}>{children}</NetworkContext.Provider>;
}

export function useNetwork(): NetworkState {
  return useContext(NetworkContext);
}
