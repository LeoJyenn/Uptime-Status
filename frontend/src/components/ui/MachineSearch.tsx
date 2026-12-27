import { useImperativeHandle, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react';

type SearchInputProps = Pick<ComponentProps<'input'>, 'onChange' | 'onCompositionStart' | 'onCompositionEnd' | 'onKeyDown'> & {
  value: string;
};

/** Keep IME drafts local: neither the fleet nor the URL should see unfinished text.
 * 输入法草稿只在搜索框内更新，不用未上屏的拼音筛选列表或改写网址。 */
export function MachineSearch({ query, onCommit, resetRef, children }: {
  query: string;
  onCommit: (query: string) => void;
  resetRef: Ref<() => void>;
  children: (input: SearchInputProps, clear: () => void) => ReactNode;
}) {
  const [draft, setDraft] = useState(query);
  const composing = useRef<'started' | 'native' | null>(null);
  const submitted = useRef(query);

  // Follow history navigation, but never replace the IME's marked text.
  useLayoutEffect(() => {
    submitted.current = query;
    if (!composing.current) setDraft(query);
  }, [query]);

  // A parent resetting every filter already clears the committed query itself.
  useImperativeHandle(resetRef, () => () => {
    composing.current = null;
    submitted.current = '';
    setDraft('');
  }, []);

  function commit(value: string) {
    composing.current = null;
    setDraft(value);
    // Some keyboards also send a final input after compositionend.
    if (submitted.current === value) return;
    submitted.current = value;
    onCommit(value);
  }

  return children({
    value: draft,
    onCompositionStart() { composing.current = 'started'; },
    onChange(event) {
      const value = event.currentTarget.value;
      // Some mobile keyboards only set isComposing, without start/end events.
      if (composing.current === 'started' || (event.nativeEvent as InputEvent).isComposing) {
        composing.current ??= 'native';
        setDraft(value);
      } else commit(value);
    },
    onCompositionEnd(event) {
      if (composing.current) commit(event.currentTarget.value);
    },
    onKeyDown(event) {
      // Escape belongs to the IME, not the public page's blur shortcut.
      if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
    },
  }, () => commit(''));
}
