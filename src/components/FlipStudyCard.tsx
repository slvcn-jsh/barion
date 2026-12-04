import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { Animated, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { formatCardTypeLabel, formatClozeFront, isClozePrompt, parseClozeBackParts } from '@/cards/cloze';
import type { EvidenceDisplay, ReviewStyle, StudyCard } from '@/domain/types';
import { useReducedMotion } from '@/hooks/useScreenActivity';
import { SourceProvenance } from '@/components/SourceProvenance';
import { StructuredAnswer } from '@/components/StructuredAnswer';
import { colors, fonts, radii } from '@/theme/colors';

type Props = {
  card: StudyCard;
  revealed: boolean;
  evidenceDisplay?: EvidenceDisplay;
  reviewStyle?: ReviewStyle;
  qualityFeedback?: 'helpful' | 'unclear' | null;
  onQualityFeedback?: (rating: 'helpful' | 'unclear') => void;
  onFlip: () => void;
};

export function getStudyCardRevealAccessibility(prompt: string, revealed: boolean) {
  const safePrompt = isClozePrompt(prompt) ? formatClozeFront(prompt) : prompt;
  return {
    accessibilityHint: 'Reveals the answer for this study card',
    accessibilityLabel: `Reveal answer: ${safePrompt}`,
    accessibilityRole: 'button' as const,
    accessibilityState: { expanded: revealed },
  };
}

export function FlipStudyCard({
  card,
  revealed,
  onFlip,
  evidenceDisplay = 'compact',
  qualityFeedback = null,
  onQualityFeedback,
}: Props) {
  const clozeMode = isClozePrompt(card.prompt);
  const frontPrompt = clozeMode ? formatClozeFront(card.prompt) : card.prompt;
  const clozeBackParts = clozeMode ? parseClozeBackParts(card.prompt) : null;
  const typeLabel = formatCardTypeLabel(card.cardType);
  const reducedMotion = useReducedMotion();
  const flip = useRef(new Animated.Value(revealed ? 1 : 0)).current;

  useEffect(() => {
    if (reducedMotion) { flip.stopAnimation(); flip.setValue(revealed ? 1 : 0); return; }
    const animation = Animated.spring(flip, {
      friction: 9,
      tension: 68,
      toValue: revealed ? 1 : 0,
      useNativeDriver: Platform.OS !== 'web',
    });
    animation.start();
    return () => animation.stop();
  }, [flip, revealed, reducedMotion]);

  const frontRotate = flip.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '180deg'],
  });
  const backRotate = flip.interpolate({
    inputRange: [0, 1],
    outputRange: ['180deg', '360deg'],
  });
  const frontOpacity = flip.interpolate({
    inputRange: [0, 0.48, 0.52, 1],
    outputRange: [1, 1, 0, 0],
  });
  const backOpacity = flip.interpolate({
    inputRange: [0, 0.48, 0.52, 1],
    outputRange: [0, 0, 1, 1],
  });

  return (
    <View style={styles.container}>
      <View style={styles.stage}>
        <Animated.View
          style={[
            styles.face,
            styles.front,
            styles.cardShadow,
            {
              opacity: frontOpacity,
              pointerEvents: revealed ? 'none' : 'auto',
              transform: [{ perspective: 1200 }, { rotateY: frontRotate }],
            },
          ]}
        >
            <Pressable
              {...getStudyCardRevealAccessibility(card.prompt, revealed)}
              onPress={onFlip}
              style={styles.cardInnerPressable}
            >
            <View style={styles.faceHeader}>
              <View style={styles.deckChip}>
                <Ionicons name="albums-outline" size={17} color={colors.tealDark} />
                <Text numberOfLines={1} style={styles.deckChipText}>
                  {card.deckTitle}
                </Text>
              </View>
              {typeLabel ? (
                <View style={styles.typePill}>
                  <Text numberOfLines={1} style={styles.typePillText}>
                    {typeLabel}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.centerContent}>
              <Text adjustsFontSizeToFit minimumFontScale={0.72} style={styles.prompt}>
                {frontPrompt}
              </Text>
            </View>

            <View style={styles.tapToReveal}>
              <Ionicons name="eye-outline" size={15} color={colors.muted} />
              <Text style={styles.tapToRevealText}>Tap card to reveal answer</Text>
            </View>
          </Pressable>
        </Animated.View>

        <Animated.View
          style={[
            styles.face,
            styles.back,
            styles.cardShadow,
            {
              opacity: backOpacity,
              pointerEvents: revealed ? 'auto' : 'none',
              transform: [{ perspective: 1200 }, { rotateY: backRotate }],
            },
          ]}
        >
          <View style={styles.faceHeader}>
            <View style={styles.deckChip}>
              <Ionicons name="checkmark-circle-outline" size={17} color={colors.green} />
              <Text numberOfLines={1} style={styles.deckChipText}>
                Answer
              </Text>
            </View>
            {typeLabel ? (
              <View style={styles.typePill}>
                <Text numberOfLines={1} style={styles.typePillText}>
                  {typeLabel}
                </Text>
              </View>
            ) : null}
          </View>

          <ScrollView
            accessibilityLabel="Study card answer"
            contentContainerStyle={styles.answerScrollContent}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.answerContent}>
              {clozeBackParts ? (
                <View style={styles.clozeCompletedCard}>
                  <Text style={styles.clozeCompletedText}>
                    {clozeBackParts.map((part, idx) => (
                      <Text key={`cloze-${idx}`} style={part.isCloze ? styles.clozeBlankRevealed : undefined}>
                        {part.text}
                      </Text>
                    ))}
                  </Text>
                </View>
              ) : null}
              <StructuredAnswer answer={card.answer} variant="study" />
              <SourceProvenance key={`${card.id}:${evidenceDisplay}`} evidence={card.evidence} initialExpanded={evidenceDisplay === 'expanded'} />
              {onQualityFeedback ? (
                <View style={styles.feedbackRow}>
                  <Text style={styles.feedbackLabel}>Card clarity</Text>
                  <View style={styles.feedbackActions}>
                    <Pressable
                      accessibilityLabel="Rate card helpful"
                      accessibilityRole="button"
                      accessibilityState={{ selected: qualityFeedback === 'helpful' }}
                      onPress={() => onQualityFeedback('helpful')}
                      style={[styles.feedbackChip, qualityFeedback === 'helpful' && styles.feedbackChipActive]}
                    >
                      <Ionicons
                        name="thumbs-up-outline"
                        size={13}
                        color={qualityFeedback === 'helpful' ? colors.tealDark : colors.slate}
                      />
                      <Text style={[styles.feedbackChipText, qualityFeedback === 'helpful' && styles.feedbackChipTextActive]}>
                        Helpful
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityLabel="Rate card unclear"
                      accessibilityRole="button"
                      accessibilityState={{ selected: qualityFeedback === 'unclear' }}
                      onPress={() => onQualityFeedback('unclear')}
                      style={[styles.feedbackChip, qualityFeedback === 'unclear' && styles.feedbackChipWarn]}
                    >
                      <Ionicons
                        name="thumbs-down-outline"
                        size={13}
                        color={qualityFeedback === 'unclear' ? colors.coral : colors.slate}
                      />
                      <Text style={[styles.feedbackChipText, qualityFeedback === 'unclear' && styles.feedbackChipTextWarn]}>
                        Unclear
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          </ScrollView>
        </Animated.View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  answerContent: {
    alignItems: 'stretch',
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 4,
    paddingVertical: 12,
  },
  answerScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  back: {
    backgroundColor: colors.surface,
  },
  cardInnerPressable: {
    flex: 1,
    justifyContent: 'space-between',
  },
  cardShadow:
    Platform.OS === 'web'
      ? {
          boxShadow: '0 10px 20px rgba(31, 41, 55, 0.08)',
        }
      : {
          elevation: 3,
          shadowColor: '#000',
          shadowOffset: { height: 10, width: 0 },
          shadowOpacity: 0.08,
          shadowRadius: 20,
        },
  centerContent: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  clozeBlankRevealed: {
    color: colors.tealDark,
    fontFamily: fonts.extraBold,
  },
  clozeCompletedCard: {
    backgroundColor: colors.surfaceMuted,
    borderColor: colors.line,
    borderRadius: radii.sm,
    borderWidth: 1,
    marginBottom: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  clozeCompletedText: {
    color: colors.ink,
    fontFamily: fonts.medium,
    fontSize: 15,
    lineHeight: 22,
  },
  container: {
    borderRadius: radii.md,
    width: '100%',
  },
  deckChip: {
    alignItems: 'center',
    backgroundColor: colors.surfaceMuted,
    borderRadius: 999,
    flex: 1,
    flexDirection: 'row',
    gap: 7,
    minHeight: 34,
    paddingHorizontal: 11,
  },
  deckChipText: {
    color: colors.tealDark,
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 12,
  },
  face: {
    backfaceVisibility: 'hidden',
    borderColor: colors.line,
    borderRadius: radii.md,
    borderWidth: 1,
    bottom: 0,
    left: 0,
    minHeight: 400,
    padding: 20,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  faceHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 12,
    marginBottom: 8,
  },
  front: {
    backgroundColor: colors.surface,
  },
  feedbackActions: {
    flexDirection: 'row',
    gap: 8,
  },
  feedbackChip: {
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderColor: colors.line,
    borderRadius: radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 5,
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  feedbackChipActive: {
    backgroundColor: colors.surfaceTeal,
    borderColor: colors.teal,
  },
  feedbackChipText: {
    color: colors.slate,
    fontFamily: fonts.semibold,
    fontSize: 11,
  },
  feedbackChipTextActive: {
    color: colors.tealDark,
  },
  feedbackChipTextWarn: {
    color: colors.coral,
  },
  feedbackChipWarn: {
    backgroundColor: '#fef2f2',
    borderColor: colors.coral,
  },
  feedbackLabel: {
    color: colors.muted,
    fontFamily: fonts.semibold,
    fontSize: 11,
  },
  feedbackRow: {
    alignItems: 'center',
    borderTopColor: colors.line,
    borderTopWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 12,
    paddingTop: 10,
  },
  prompt: {
    color: colors.ink,
    fontFamily: fonts.extraBold,
    fontSize: 27,
    lineHeight: 36,
    textAlign: 'center',
  },
  stage: {
    minHeight: 400,
  },
  tapToReveal: {
    alignItems: 'center',
    alignSelf: 'center',
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 6,
  },
  tapToRevealText: {
    color: colors.muted,
    fontFamily: fonts.medium,
    fontSize: 12,
  },
  typePill: {
    backgroundColor: colors.canvas,
    borderColor: colors.line,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  typePillText: {
    color: colors.slate,
    fontFamily: fonts.bold,
    fontSize: 11,
  },
});
