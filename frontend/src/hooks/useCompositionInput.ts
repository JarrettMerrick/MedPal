import { useState, useCallback, useRef, useEffect } from 'react';

export function useCompositionInput(
  externalValue: string,
  onCommit: (value: string) => void
) {
  const [value, setValue] = useState(externalValue);
  const isComposing = useRef(false);

  useEffect(() => {
    if (!isComposing.current) {
      setValue(externalValue);
    }
  }, [externalValue]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const newValue = e.target.value;
      setValue(newValue);
      
      if (!isComposing.current) {
        onCommit(newValue);
      }
    },
    [onCommit]
  );

  const handleCompositionStart = useCallback(() => {
    isComposing.current = true;
  }, []);

  const handleCompositionEnd = useCallback(
    (e: React.CompositionEvent<HTMLInputElement>) => {
      isComposing.current = false;
      const finalValue = e.currentTarget.value;
      setValue(finalValue);
      onCommit(finalValue);
    },
    [onCommit]
  );

  return {
    value,
    handleChange,
    handleCompositionStart,
    handleCompositionEnd,
  };
}
