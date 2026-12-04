import { useEffect, useRef } from 'react';
import { inlineMenu } from '../ai/inline';
import { editor } from './controller';

export function Editor() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    editor.attach(ref.current!, [inlineMenu()]);
    return () => editor.detach();
  }, []);
  return <div ref={ref} className="h-full min-h-0 overflow-hidden" />;
}
