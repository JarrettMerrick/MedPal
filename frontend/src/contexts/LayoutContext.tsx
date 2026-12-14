
import { createContext, useContext } from 'react';

export interface LayoutContextType {
  sidebarCollapsed: boolean;
}

const LayoutContext = createContext<LayoutContextType>({
  sidebarCollapsed: false,
});

export const useLayout = () => useContext(LayoutContext);
export default LayoutContext;
