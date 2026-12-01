import { Ionicons } from '@expo/vector-icons';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useEffect, useRef } from 'react';

import { AppButton } from '@/components/AppButton';
import { colors, fonts, radii } from '@/theme/colors';

type Props = {
  visible: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  confirmIcon?: keyof typeof Ionicons.glyphMap;
  eyebrow?: string;
  busyLabel?: string;
  icon?: keyof typeof Ionicons.glyphMap;
  reviewedCardCount?: number;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

export function ConfirmDialog({
  visible,
  title,
  body,
  confirmLabel,
  confirmIcon = 'trash-outline',
  eyebrow = 'MOVE TO TRASH',
  busyLabel = 'Moving…',
  icon = 'trash-outline',
  reviewedCardCount = 0,
  busy = false,
  onCancel,
  onConfirm,
}: Props) {
  return (
    <Modal
      animationType="fade"
      onRequestClose={onCancel}
      transparent
      visible={visible}
    >
      <View style={styles.backdrop}>
        <Pressable
          accessibilityHint="Dismiss confirmation without making changes"
          accessibilityLabel="Dismiss confirmation backdrop"
          accessibilityRole="button"
          onPress={onCancel}
          style={StyleSheet.absoluteFill}
        />
        <View
          accessibilityLabel={title}
          accessibilityRole="alert"
          accessibilityViewIsModal
          style={styles.dialog}
        >
          <WebDialogFocusManager onCancel={onCancel} visible={visible} />
          <Pressable
            accessibilityHint="Dismiss confirmation without making changes"
            accessibilityLabel="Close confirmation"
            accessibilityRole="button"
            hitSlop={8}
            onPress={onCancel}
            style={styles.closeButton}
          >
            <Ionicons name="close" size={20} color={colors.inkSoft} />
          </Pressable>
          <View style={styles.icon}>
            <Ionicons name={icon} size={24} color={colors.red} />
          </View>
          <View style={styles.copy}>
            <Text style={styles.eyebrow}>{eyebrow}</Text>
            <Text style={styles.title}>{title}</Text>
            <Text style={styles.body}>{body}</Text>
          </View>
          {reviewedCardCount > 0 ? (
            <View style={styles.warning}>
              <Ionicons name="warning-outline" size={19} color={colors.red} />
              <Text style={styles.warningText}>
                {reviewedCardCount} reviewed card{reviewedCardCount === 1 ? '' : 's'} with scheduling history will be hidden too. Restoring this item restores that history.
              </Text>
            </View>
          ) : null}
          <View style={styles.actions}>
            <AppButton disabled={busy} label="Cancel" variant="secondary" onPress={onCancel} />
            <AppButton
              disabled={busy}
              icon={confirmIcon}
              label={busy ? busyLabel : confirmLabel}
              variant="danger"
              onPress={onConfirm}
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function WebDialogFocusManager({ onCancel, visible }: { onCancel: () => void; visible: boolean }) {
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;

    const captureFocus = () => {
      if (!visible && document.activeElement instanceof HTMLElement) {
        lastFocusedRef.current = document.activeElement;
      }
    };

    document.addEventListener('focusin', captureFocus);
    captureFocus();
    return () => document.removeEventListener('focusin', captureFocus);
  }, [visible]);

  useEffect(() => {
    if (!visible || typeof document === 'undefined') return undefined;

    const previouslyFocused = lastFocusedRef.current;
    let removeKeydownListener = () => {};
    const setupTimer = window.setTimeout(() => {
      const dialog = document.querySelector<HTMLElement>('[role="alert"]');
      if (!dialog) return;

      const getFocusable = () => Array.from(
        dialog.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])'),
      ).filter((element) => !element.hasAttribute('disabled') && element.getAttribute('aria-hidden') !== 'true');

      getFocusable()[0]?.focus();

      function handleKeyDown(event: KeyboardEvent) {
        if (event.key === 'Escape') {
          event.preventDefault();
          onCancelRef.current();
          return;
        }
        if (event.key !== 'Tab') return;

        const current = getFocusable();
        if (!current.length) return;
        const currentIndex = current.indexOf(document.activeElement as HTMLElement);
        if (event.shiftKey && (currentIndex <= 0 || currentIndex === -1)) {
          event.preventDefault();
          current[current.length - 1]?.focus();
        } else if (!event.shiftKey && (currentIndex === current.length - 1 || currentIndex === -1)) {
          event.preventDefault();
          current[0]?.focus();
        }
      }

      document.addEventListener('keydown', handleKeyDown);
      removeKeydownListener = () => document.removeEventListener('keydown', handleKeyDown);
    }, 0);

    return () => {
      window.clearTimeout(setupTimer);
      removeKeydownListener();
      previouslyFocused?.focus();
    };
  }, [visible]);

  return null;
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 9, justifyContent: 'flex-end' },
  backdrop: { alignItems: 'center', backgroundColor: 'rgba(15, 45, 96, 0.42)', flex: 1, justifyContent: 'center', padding: 18 },
  body: { color: colors.muted, fontFamily: fonts.regular, fontSize: 13, lineHeight: 20 },
  closeButton: { alignItems: 'center', alignSelf: 'flex-end', borderRadius: radii.pill, height: 40, justifyContent: 'center', width: 40 },
  copy: { gap: 6 },
  dialog: { backgroundColor: colors.surface, borderRadius: radii.lg, gap: 16, maxWidth: 500, padding: 22, position: 'relative', width: '100%', zIndex: 1 },
  eyebrow: { color: colors.red, fontFamily: fonts.bold, fontSize: 10, letterSpacing: 1.25 },
  icon: { alignItems: 'center', backgroundColor: colors.dangerSurface, borderRadius: 15, height: 50, justifyContent: 'center', width: 50 },
  title: { color: colors.ink, fontFamily: fonts.extraBold, fontSize: 21, lineHeight: 28 },
  warning: { alignItems: 'flex-start', backgroundColor: colors.dangerSurface, borderRadius: radii.sm, flexDirection: 'row', gap: 9, padding: 12 },
  warningText: { color: colors.red, flex: 1, fontFamily: fonts.semibold, fontSize: 12, lineHeight: 18 },
});
