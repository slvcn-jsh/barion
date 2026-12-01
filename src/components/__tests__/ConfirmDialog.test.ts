import { Children, ReactElement, ReactNode } from 'react';

import { ConfirmDialog } from '@/components/ConfirmDialog';

jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));

type ElementWithProps = ReactElement<Record<string, unknown> & { children?: ReactNode }>;

describe('ConfirmDialog accessibility', () => {
  it('marks the destructive confirmation as a modal alert dialog', () => {
    const modal = ConfirmDialog({
      body: 'This removes the deck.',
      confirmLabel: 'Move to trash',
      onCancel: jest.fn(),
      onConfirm: jest.fn(),
      title: 'Move deck to trash?',
      visible: true,
    }) as ElementWithProps;
    const backdrop = Children.toArray(modal.props.children)[0] as ElementWithProps;
    const [dismiss, dialog] = Children.toArray(backdrop.props.children) as ElementWithProps[];

    expect(dismiss.props.accessibilityRole).toBe('button');
    expect(dismiss.props.accessibilityHint).toContain('Dismiss confirmation');
    expect(dialog.props.accessibilityRole).toBe('alert');
    expect(dialog.props.accessibilityViewIsModal).toBe(true);
    expect(dialog.props.accessibilityLabel).toBe('Move deck to trash?');

    const closeButton = Children.toArray(dialog.props.children)
      .map((child) => child as ElementWithProps)
      .find((child) => child.props.accessibilityLabel === 'Close confirmation');
    expect(closeButton?.props.accessibilityRole).toBe('button');
    expect(closeButton?.props.accessibilityHint).toContain('Dismiss confirmation');
  });
});
