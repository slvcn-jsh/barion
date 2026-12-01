import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { AppButton } from '@/components/AppButton';
import { BrandMark } from '@/components/BrandMark';
import { colors, fonts } from '@/theme/colors';

export function LoadingState({ label = 'Loading' }: { label?: string }) {
  return (
    <View style={styles.center}>
      <BrandMark compact size={46} />
      <ActivityIndicator color={colors.teal} />
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

export function EmptyState({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <View style={styles.center}>
      <BrandMark compact size={52} />
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.label}>{body}</Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    flex: 1,
    gap: 10,
    justifyContent: 'center',
    padding: 24,
  },
  label: {
    color: colors.muted,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  title: {
    color: colors.ink,
    fontFamily: fonts.bold,
    fontSize: 18,
    textAlign: 'center',
  },
});

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <View style={styles.center}>
    <Text accessibilityRole="alert" style={styles.title}>Something could not be loaded</Text>
    <Text style={styles.label}>{message}</Text>
    <AppButton label="Try again" icon="refresh" onPress={onRetry} />
  </View>;
}

export function LoadErrorNotice({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  if (!message) return null;
  return <View style={{ gap: 10, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.line }}>
    <Text accessibilityRole="alert" style={styles.label}>{message}</Text>
    <AppButton variant="secondary" label="Try loading again" onPress={onRetry} />
  </View>;
}
