import { StyleSheet, Text, View } from 'react-native';

import { parseAnswerSections, studyAnswerSections } from '@/cards/answerView';
import { colors, fonts, radii } from '@/theme/colors';

type Props = {
  answer: string;
  variant?: 'study' | 'preview' | 'candidate';
};

export function StructuredAnswer({ answer, variant = 'preview' }: Props) {
  const sections = variant === 'study' ? studyAnswerSections(answer) : parseAnswerSections(answer);
  const study = variant === 'study';
  const candidate = variant === 'candidate';

  return (
    <View style={[styles.wrapper, study && styles.studyWrapper, candidate && styles.candidateWrapper]}>
      {sections.map((section, index) => {
        const isPrimaryStudy = study && (index === 0 || section.label?.toLowerCase() === 'answer');
        const isSecondaryCallout = study && !isPrimaryStudy;
        return (
          <View
            key={`${section.label ?? 'body'}-${index}`}
            style={[
              styles.section,
              !study && index > 0 && styles.sectionDivider,
              isSecondaryCallout && styles.studyCallout,
            ]}
          >
            {section.label && !(study && index === 0 && section.label.toLowerCase() === 'answer') ? (
              <Text style={styles.label}>{section.label}</Text>
            ) : null}
            <Text
              style={[
                styles.body,
                isPrimaryStudy && styles.studyPrimaryBody,
                isSecondaryCallout && styles.studySecondaryBody,
                candidate && styles.candidateBody,
              ]}
            >
              {section.body}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    color: colors.inkSoft,
    fontFamily: fonts.medium,
    fontSize: 14,
    lineHeight: 21,
  },
  candidateBody: {
    color: colors.inkSoft,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 22,
  },
  candidateWrapper: {
    backgroundColor: colors.canvas,
    borderColor: colors.line,
    borderRadius: radii.md,
    borderWidth: 1,
    padding: 12,
  },
  label: {
    color: colors.tealDark,
    fontFamily: fonts.bold,
    fontSize: 10,
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  section: {
    gap: 4,
  },
  sectionDivider: {
    borderTopColor: colors.line,
    borderTopWidth: 1,
    paddingTop: 9,
  },
  studyCallout: {
    backgroundColor: colors.canvas,
    borderColor: colors.line,
    borderRadius: radii.sm,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  studyPrimaryBody: {
    color: colors.ink,
    fontFamily: fonts.bold,
    fontSize: 17,
    lineHeight: 25,
  },
  studySecondaryBody: {
    color: colors.inkSoft,
    fontFamily: fonts.medium,
    fontSize: 14,
    lineHeight: 21,
  },
  studyWrapper: {
    gap: 11,
    width: '100%',
  },
  wrapper: {
    gap: 9,
    width: '100%',
  },
});
