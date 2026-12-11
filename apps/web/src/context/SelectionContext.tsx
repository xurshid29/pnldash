import { createContext, useContext, useState, type ReactNode } from 'react';

interface SelectionContextType {
  selected: string | null;
  setSelected: (ticker: string | null) => void;
}

const SelectionContext = createContext<SelectionContextType | undefined>(undefined);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <SelectionContext.Provider value={{ selected, setSelected }}>
      {children}
    </SelectionContext.Provider>
  );
}

// The same, for a small shared piece that can also stand outside the provider: null there.
export function useSelectionOptional() {
  return useContext(SelectionContext) ?? null;
}

export function useSelection() {
  const ctx = useContext(SelectionContext);
  if (!ctx) throw new Error('useSelection must be used within SelectionProvider');
  return ctx;
}
