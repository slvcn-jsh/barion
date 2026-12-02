import { Ionicons } from '@expo/vector-icons';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { sendBariChatMessage } from '@/ai/bariChat';
import { inspectCloudAiReadiness, type CloudAiReadiness } from '@/ai/cloudReadiness';
import type { BariChatSourceSegment, BariCitation } from '@/ai/types';
import { createId } from '@/domain/ids';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ModalFocusScope } from '@/components/ModalFocusScope';
import { AppButton } from '@/components/AppButton';
import { createSupabaseAccessTokenProvider } from '@/auth';
import { BariMascot } from '@/components/BariMascot';
import { BariModel, type Bari3DState } from '@/components/bari3d';
import { clearBariConversation, getBariConversationMessages, getOrCreateBariConversation, saveBariMessage } from '@/storage/repository';
import { colors, fonts, radii } from '@/theme/colors';

export type ChatMessage = {
  id: string;
  role: 'user' | 'bari';
  text: string;
  citations?: BariCitation[];
  evidence?: BariChatSourceSegment[];
  provenanceLabel?: string;
  createdAt: string;
  saveState?: 'saving' | 'failed';
};

type Props = {
  visible: boolean;
  onClose: () => void;
  contextType?: 'card' | 'deck' | 'general';
  contextId?: string;
  contextTitle?: string;
  evidence?: BariChatSourceSegment[];
  resolveEvidence?: (query: string) => Promise<BariChatSourceSegment[]>;
  initialPrompt?: string;
};

const SUGGESTIONS = [
  'Why does this matter clinically?',
  'Explain the mechanism',
  'Key memory hook to remember',
  'What are the main risks or contraindications?',
];

const BARI_TRANSIENT_STATE_MS = 3600;

const BARI_STATE_MESSAGE: Record<Bari3DState, string> = {
  idle: 'Ready for your next study question.',
  greeting: 'Source-grounded explanations from your study materials.',
  thinking: 'Reading your notes and checking source evidence…',
  explaining: 'Building your explanation from linked evidence.',
  celebrating: 'Strong work. Keep the momentum going.',
  encouraging: 'You are making progress. Keep asking questions.',
  offline: 'Offline answer ready from evidence stored on this device.',
  error: 'Bari hit a problem. Your chat and notes remain safe.',
};

const ChatMessageBubble = React.memo(function ChatMessageBubble({
  msg,
  expandedLocator,
  onToggleCitation,
  evidence,
}: {
  msg: ChatMessage;
  expandedLocator: string | null;
  onToggleCitation: (locator: string) => void;
  evidence: BariChatSourceSegment[];
}) {
  return (
    <View
      style={[
        styles.messageBubble,
        msg.role === 'user' ? styles.userBubble : styles.bariBubble,
      ]}
    >
      {msg.role === 'bari' ? (
        <View style={styles.bariHeaderRow}>
          <BariMascot size="sm" expression="explaining" showBadge animated={false} />
          <Text style={styles.bariName}>Bari</Text>
          {msg.provenanceLabel ? (
            <View style={styles.provenancePill}>
              <Text numberOfLines={1} style={styles.provenanceText}>
                {msg.provenanceLabel}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      <Text
        style={[
          styles.messageText,
          msg.role === 'user' ? styles.userMessageText : styles.bariMessageText,
        ]}
      >
        {msg.text}
      </Text>

      {msg.citations && msg.citations.length > 0 ? (
        <View style={styles.citationsContainer}>
          <Text style={styles.citationsLabel}>SOURCE EVIDENCE</Text>
          <View style={styles.citationPills}>
            {msg.citations.map((cit, idx) => {
              const locator = cit.locator || `Source ${idx + 1}`;
              const isExpanded = expandedLocator === locator;
              const matchingSegment = (msg.evidence || evidence).find(
                (e) => e.locator === cit.locator || e.segmentId === cit.segmentId,
              );

              return (
                <View key={`cit-${idx}`} style={styles.citationItem}>
                  <Pressable
                    accessibilityLabel={`View citation: ${locator}`}
                    accessibilityRole="button"
                    onPress={() => onToggleCitation(locator)}
                    style={[styles.citationPill, isExpanded && styles.citationPillActive]}
                  >
                    <Ionicons name="bookmark-outline" size={13} color={colors.tealDark} />
                    <Text style={styles.citationText}>{locator}</Text>
                    <Ionicons
                      name={isExpanded ? 'chevron-up' : 'chevron-down'}
                      size={12}
                      color={colors.tealDark}
                    />
                  </Pressable>

                  {isExpanded && matchingSegment ? (
                    <View style={styles.expandedCitationCard}>
                      <Text style={styles.expandedCitationPath}>
                        {matchingSegment.sectionPath || matchingSegment.locator}
                      </Text>
                      <Text style={styles.expandedCitationText}>
                        {matchingSegment.text}
                      </Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}
    </View>
  );
});

export function BariChatModal({
  visible,
  onClose,
  contextType = 'general',
  contextId,
  contextTitle,
  evidence = [],
  resolveEvidence,
  initialPrompt,
}: Props) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const epoch = useRef(0);
  const sendLock = useRef(false);
  const [bariState, setBariState] = useState<Bari3DState>('greeting');
  const [expandedCitation, setExpandedCitation] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failedSaves, setFailedSaves] = useState<Record<string, { message: ChatMessage; conversationId: string }>>({});
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [cloudReadiness, setCloudReadiness] = useState<CloudAiReadiness | null>(null);
  const [slowWake, setSlowWake] = useState(false);
  const requestController = useRef<AbortController | null>(null);
  const pendingAnswers = useRef(new Map<string, () => Promise<void>>());
  const historyLock = useRef(false);
  const autoScroll = useRef(true);
  const flatListRef = useRef<FlatList<ChatMessage>>(null);

  useEffect(() => {
    if (bariState !== 'greeting' && bariState !== 'explaining') return;
    const timeout = setTimeout(() => setBariState('idle'), BARI_TRANSIENT_STATE_MS);
    return () => clearTimeout(timeout);
  }, [bariState]);

  useEffect(() => {
    if (!loading) {
      setSlowWake(false);
      return;
    }
    const timeout = setTimeout(() => setSlowWake(true), 8000);
    return () => clearTimeout(timeout);
  }, [loading]);

  useEffect(() => {
    const version = ++epoch.current;
    requestController.current?.abort(); requestController.current = null;
    pendingAnswers.current.clear(); historyLock.current = false;
    setFailedSaves({}); setNotice(null); setHasMore(false); setNextCursor(undefined); setLoadingHistory(false);
    sendLock.current = false;
    setLoading(false);
    setConversationId(null);
    setMessages([]);
    setInput(initialPrompt || '');
    setExpandedCitation(null);
    setCloudReadiness(null);
    setInitializing(true);
    if (!visible) return;
    setBariState('greeting');
    let active = true;
    void inspectCloudAiReadiness()
      .then((nextReadiness) => {
        if (active && version === epoch.current) setCloudReadiness(nextReadiness);
      })
      .catch(() => undefined);
    void (async () => {
      try {
        const conv = await getOrCreateBariConversation(
          contextType,
          contextId,
          contextTitle || 'Study Assistant',
        );
        if (!active || version !== epoch.current) return;
        setConversationId(conv.id);
        setHasMore(Boolean(conv.hasMore)); setNextCursor(conv.nextCursor);
        setInitializing(false);
        if (conv.messages.length > 0) {
          setBariState('idle');
          setMessages(
            conv.messages.map((m) => ({
              id: m.id,
              role: m.role,
              text: m.text,
              citations: m.citations,
              evidence: m.evidence,
              createdAt: m.createdAt,
            })),
          );
        } else {
          setMessages([{
            id: 'msg-greeting',
            role: 'bari',
            text: evidence.length ? "Ask a question about the linked source evidence." : "Open a card or source first to ask grounded study questions. Your local library remains available offline.",
            createdAt: new Date().toISOString(),
          }]);
        }

      } catch {
        if (!active) return;
        setInitializing(false);
        setBariState('error');
        setMessages([{
          id: 'msg-greeting-fallback',
          role: 'bari',
          text: 'This conversation could not be opened. Close Bari and try again. Your library is unchanged.',
          createdAt: new Date().toISOString(),
        }]);
      }
    })();
    return () => { active = false; epoch.current += 1; requestController.current?.abort(); };
  }, [visible, contextId, contextType, contextTitle, initialPrompt, evidence.length]);

  async function persistMessage(message: ChatMessage, targetConversation: string, version: number) {
    try {
      await saveBariMessage(targetConversation, message.role, message.text, message.citations ?? [], message.evidence ?? [], message.id, message.createdAt);
      if (version === epoch.current) {
        setFailedSaves((previous) => { const next = { ...previous }; delete next[message.id]; return next; });
        setMessages((previous) => previous.map((item) => item.id === message.id ? { ...item, saveState: undefined } : item));
      }
      return true;
    } catch {
      if (version === epoch.current) {
        setFailedSaves((previous) => ({ ...previous, [message.id]: { message, conversationId: targetConversation } }));
        setMessages((previous) => previous.map((item) => item.id === message.id ? { ...item, saveState: 'failed' } : item));
        setNotice('A message is not saved on this device. Retry saving before closing Bari. Saving an existing answer does not request AI again.');
      }
      return false;
    }
  }

  async function requestAnswer(
    targetConversation: string,
    text: string,
    history: { role: 'user' | 'bari'; text: string }[],
    activeEvidence: BariChatSourceSegment[],
    version: number,
  ) {
    if (version !== epoch.current) return;
    const controller = new AbortController(); requestController.current = controller;
    setBariState('thinking');
    try {
      const response = await sendBariChatMessage({ conversationId: targetConversation, message: text, history, evidence: activeEvidence, mode: 'source-strict' }, {
        accessTokenProvider: createSupabaseAccessTokenProvider(), signal: controller.signal,
      });
      if (version !== epoch.current || controller.signal.aborted) return;
      const isLocalFallback = response.generation.provider === 'local-fallback';
      const warnings = Array.isArray(response.warnings) ? response.warnings : [];
      const message: ChatMessage = {
        id: createId('msg'),
        role: 'bari',
        text: response.message,
        citations: response.citations,
        evidence: response.evidence,
        provenanceLabel: isLocalFallback ? 'Offline source excerpt' : 'Cloud AI',
        createdAt: new Date().toISOString(),
        saveState: 'saving',
      };
      autoScroll.current = true; setMessages((previous) => [...previous, message]);
      setBariState(isLocalFallback ? 'offline' : 'explaining');
      if (isLocalFallback) {
        if (warnings.includes('fallback_reason:rate_limited')) {
          setNotice('Cloud AI rate limit reached. Showing an offline source excerpt instead.');
        } else if (warnings.includes('fallback_reason:authentication_error')) {
          setNotice('Sign-in expired. Showing an offline source excerpt until you sign in again.');
        }
      }
      await persistMessage(message, targetConversation, version);
    } catch {
      if (version !== epoch.current || controller.signal.aborted) return;
      setBariState('error'); setNotice('The answer did not finish. Your saved question remains available. You can ask again; a new request may reach the configured service.');
    } finally { if (requestController.current === controller) requestController.current = null; }
  }

  async function handleSend(promptText?: string) {
    const text = (promptText || input).trim();
    if (!text || sendLock.current || initializing || !visible || !conversationId) return;
    if (!evidence.length && !resolveEvidence) { setNotice('Choose a card or source with linked evidence before asking a study question.'); return; }
    sendLock.current = true; setLoading(true); setNotice(null);
    const version = epoch.current;
    try {
      let activeEvidence = evidence;
      if (!activeEvidence.length && resolveEvidence) {
        activeEvidence = await resolveEvidence(text).catch(() => []);
        if (version !== epoch.current) return;
      }
      if (!activeEvidence.length) {
        setNotice('Choose a card or source with linked evidence before asking a study question.');
        return;
      }
      const message: ChatMessage = { id: createId('msg'), role: 'user', text, createdAt: new Date().toISOString(), saveState: 'saving' };
      const history = messages.filter((item) => !item.id.startsWith('msg-greeting') && item.saveState !== 'failed').slice(-10).map((item) => ({ role: item.role, text: item.text }));
      const answer = () => requestAnswer(conversationId, text, history, activeEvidence, version);
      pendingAnswers.current.set(message.id, answer);
      autoScroll.current = true; setMessages((previous) => [...previous, message]); setInput('');
      if (!await persistMessage(message, conversationId, version)) return;
      pendingAnswers.current.delete(message.id);
      await answer();
    } finally { if (version === epoch.current) { sendLock.current = false; setLoading(false); } }
  }

  function cancelResponse() {
    requestController.current?.abort(); requestController.current = null;
    epoch.current += 1; sendLock.current = false; setLoading(false); setBariState('idle');
    pendingAnswers.current.clear();
    setNotice('Response canceled on this device. A server that already received the request may finish processing it. Saved messages remain available.');
  }
  function closeChat() {
    if (loading) cancelResponse();
    if (Object.keys(failedSaves).length) setConfirmClose(true); else onClose();
  }
  async function retrySave(id: string) {
    const failed = failedSaves[id];
    if (!failed || sendLock.current) return;
    sendLock.current = true; setLoading(true);
    const version = epoch.current;
    try {
      if (!await persistMessage(failed.message, failed.conversationId, version)) return;
      const answer = pendingAnswers.current.get(id); pendingAnswers.current.delete(id);
      if (answer) await answer();
      if (version === epoch.current) setNotice('Message saved on this device.');
    } finally { if (version === epoch.current) { sendLock.current = false; setLoading(false); } }
  }
  async function loadOlder() {
    if (!conversationId || !hasMore || !nextCursor || historyLock.current) return;
    historyLock.current = true; setLoadingHistory(true); const version = epoch.current;
    try {
      const page = await getBariConversationMessages(conversationId, { before: nextCursor, limit: 50 });
      if (version !== epoch.current) return;
      autoScroll.current = false;
      setMessages((previous) => [...page.messages, ...previous].filter((item, index, all) => all.findIndex((other) => other.id === item.id) === index));
      setHasMore(page.hasMore); setNextCursor(page.nextCursor);
    } catch { if (version === epoch.current) setNotice('Older messages could not be loaded. Try again.'); }
    finally { if (version === epoch.current) { historyLock.current = false; setLoadingHistory(false); } }
  }
  async function clearChat() {
    if (!conversationId || sendLock.current) return;
    sendLock.current = true; setLoading(true); requestController.current?.abort(); epoch.current += 1;
    try {
      await clearBariConversation(conversationId);
      pendingAnswers.current.clear(); setFailedSaves({}); setMessages([]); setHasMore(false); setNextCursor(undefined);
      setConfirmClear(false); setNotice('Saved chat cleared from this device. This does not retract messages already sent to a provider.');
    } catch { setConfirmClear(false); setNotice('Chat could not be cleared. Your existing messages remain available.'); }
    finally { sendLock.current = false; setLoading(false); }
  }

  const toggleCitation = useCallback((locator: string) => {
    setExpandedCitation((prev) => (prev === locator ? null : locator));
  }, []);

  const renderMessageItem = useCallback(({ item }: { item: ChatMessage }) => (
    <ChatMessageBubble
      evidence={evidence}
      expandedLocator={expandedCitation}
      msg={item}
      onToggleCitation={toggleCitation}
    />
  ), [evidence, expandedCitation, toggleCitation]);

  return (
    <Modal animationType="slide" transparent visible={visible} onRequestClose={closeChat}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.modalOverlay}
      >
        <View nativeID="bari-chat-dialog" role="dialog" accessibilityLabel="Bari source chat" accessibilityViewIsModal style={styles.modalContent}>
          <ModalFocusScope nativeID="bari-chat-dialog" visible={visible && !confirmClear && !confirmClose} onClose={closeChat} />
          {/* Header */}
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <BariMascot size="sm" expression={loading ? 'thinking' : 'idle'} showBadge />
              <View style={styles.headerTitles}>
                <Text style={styles.headerTitle}>Ask Bari</Text>
                {contextTitle ? (
                  <Text numberOfLines={1} style={styles.headerSubtitle}>
                    {contextTitle}
                  </Text>
                ) : null}
              </View>
            </View>
            <Pressable
              accessibilityLabel="Close Bari chat"
              accessibilityRole="button"
              onPress={closeChat}
              style={styles.closeButton}
            >
              <Ionicons name="close" size={22} color={colors.inkSoft} />
            </Pressable>
          </View>

          <View style={[styles.mascotHero, messages.length > 1 && styles.mascotHeroCompact]}>
            <BariModel
              size={messages.length > 1 ? 72 : 96}
              state={bariState} animated={visible}
              style={styles.mascotHeroModel}
            />
            <View style={styles.mascotHeroText}>
              <Text style={styles.mascotHeroTitle}>Bari Study Companion</Text>
              <Text style={styles.mascotHeroTagline}>LEARN TODAY. HEAL TOMORROW.</Text>
              <Text style={styles.mascotHeroBody}>{BARI_STATE_MESSAGE[bariState]}</Text>
            </View>
          </View>

          {notice ? <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}><Text accessibilityLiveRegion="polite" style={styles.messageText}>{notice}</Text></View> : null}
          {cloudReadiness?.actionRoute && cloudReadiness.actionLabel ? (
            <View style={styles.readinessBanner}>
              <Text style={styles.readinessBannerText}>Offline fallback active: {cloudReadiness.summary}</Text>
              <AppButton
                label={cloudReadiness.actionLabel}
                variant="secondary"
                onPress={() => {
                  const target = cloudReadiness.actionRoute!;
                  closeChat();
                  void import('expo-router').then(({ router }) => router.push(target));
                }}
              />
            </View>
          ) : null}
          <View style={{ paddingHorizontal: 16, gap: 8, flexDirection: 'row', flexWrap: 'wrap' }}>
            {loading ? <AppButton label="Cancel response" variant="quiet" onPress={cancelResponse} /> : null}
            <AppButton label="Clear saved chat" variant="quiet" disabled={initializing || loading || !conversationId} onPress={() => setConfirmClear(true)} />
          </View>
          {Object.values(failedSaves).map(({ message }) => <View key={message.id} style={{ paddingHorizontal: 16, paddingVertical: 5 }}><AppButton label={`Retry saving ${message.role === 'user' ? 'question' : 'answer'}`} variant="secondary" disabled={loading} onPress={() => void retrySave(message.id)} /></View>)}
          {/* Chat Messages */}
          <FlatList
            ref={flatListRef}
            data={messages}
            keyExtractor={(msg) => msg.id}
            contentContainerStyle={styles.messageList}
            onContentSizeChange={() => { if (autoScroll.current) flatListRef.current?.scrollToEnd({ animated: true }); }}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            ListHeaderComponent={hasMore ? <AppButton label={loadingHistory ? "Loading older messages" : "Load older messages"} disabled={loadingHistory} variant="secondary" onPress={() => void loadOlder()} /> : null}
            style={styles.scrollArea}
            ListFooterComponent={
              loading ? (
                <View style={[styles.messageBubble, styles.bariBubble, styles.loadingBubble]}>
                  <BariMascot size="sm" expression="thinking" />
                  <ActivityIndicator color={colors.teal} size="small" style={styles.loadingSpinner} />
                  <Text style={styles.loadingText}>
                    {slowWake
                      ? 'Waking Cloud AI server (free hosting may take 30–50s on first request)…'
                      : 'Bari is reading your notes…'}
                  </Text>
                </View>
              ) : null
            }
            renderItem={renderMessageItem}
          />

          {/* Suggested Prompts */}
          {messages.length <= 2 && !loading && !initializing && evidence.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.suggestionRow}
            >
              {SUGGESTIONS.map((sugg, i) => (
                <Pressable
                  key={`sugg-${i}`}
                  accessibilityRole="button"
                  onPress={() => void handleSend(sugg)}
                  style={styles.suggestionChip}
                >
                  <Ionicons name="sparkles-outline" size={12} color={colors.blueDark} />
                  <Text style={styles.suggestionText}>{sugg}</Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}

          {/* Input Row */}
          <View style={styles.inputContainer}>
            <TextInput
              accessibilityLabel="Message Bari"
              editable={!loading && !initializing}
              multiline
              onChangeText={setInput}
              placeholder="Ask about this concept or mechanism…"
              placeholderTextColor={colors.slate}
              style={styles.textInput}
              value={input}
            />
            <Pressable
              accessibilityLabel="Send message"
              accessibilityRole="button"
              accessibilityState={{ disabled: !input.trim() || loading || initializing }}
              disabled={!input.trim() || loading || initializing}
              onPress={() => void handleSend()}
              style={[
                styles.sendButton,
                (!input.trim() || loading) && styles.sendButtonDisabled,
              ]}
            >
              <Ionicons
                name="arrow-up"
                size={20}
                color={!input.trim() || loading ? colors.slate : colors.surface}
              />
            </Pressable>
          </View>
          <Text style={styles.groundedFooter}>Grounded in your saved notes — study aid, not medical advice.</Text>
        </View>
      </KeyboardAvoidingView>
      <ConfirmDialog visible={confirmClear} eyebrow="LOCAL CHAT DATA" title="Clear this saved chat?" body="Messages in this conversation will be deleted from this device. Requests already sent to a provider cannot be retracted here." confirmLabel="Clear saved chat" busy={loading} onCancel={() => setConfirmClear(false)} onConfirm={() => void clearChat()} />
      <ConfirmDialog visible={confirmClose} eyebrow="UNSAVED MESSAGES" title="Close with unsaved messages?" body="Some messages could not be saved. Retry saving to keep them after closing Bari. Closing discards those unsaved copies." confirmLabel="Close without saving" onCancel={() => setConfirmClose(false)} onConfirm={() => { setConfirmClose(false); onClose(); }} />
    </Modal>
  );
}

const styles = StyleSheet.create({
  mascotHero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: '#EEF6FF',
    borderRadius: radii.lg,
    padding: 14,
    borderWidth: 1,
    borderColor: '#D0E4FF',
    marginHorizontal: 16,
    marginTop: 12,
  },
  mascotHeroCompact: {
    paddingVertical: 8,
  },
  mascotHeroText: {
    flex: 1,
    gap: 2,
  },
  mascotHeroModel: {
    flexShrink: 0,
  },
  mascotHeroTitle: {
    fontFamily: fonts.bold,
    fontSize: 15,
    color: colors.blueDark,
  },
  mascotHeroTagline: {
    fontFamily: fonts.semibold,
    fontSize: 9,
    letterSpacing: 1.2,
    color: colors.tealDark,
  },
  mascotHeroBody: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.inkSoft,
    lineHeight: 16,
    marginTop: 2,
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 45, 96, 0.45)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    maxHeight: '88%',
    minHeight: '60%',
    display: 'flex',
    flexDirection: 'column',
    ...(Platform.OS === 'web'
      ? { boxShadow: '0 -4px 10px rgba(0, 0, 0, 0.15)' }
      : {
          elevation: 8,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: -4 },
          shadowOpacity: 0.15,
          shadowRadius: 10,
        }),
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  headerTitles: {
    flex: 1,
  },
  headerTitle: {
    fontFamily: fonts.semibold,
    fontSize: 16,
    color: colors.ink,
  },
  headerSubtitle: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.inkSoft,
    marginTop: 1,
  },
  closeButton: {
    padding: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceMuted,
  },
  scrollArea: {
    flex: 1,
  },
  messageList: {
    padding: 16,
    gap: 12,
  },
  messageBubble: {
    borderRadius: radii.lg,
    padding: 14,
    maxWidth: '88%',
  },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: colors.blueDark,
    borderBottomRightRadius: radii.sm,
  },
  bariBubble: {
    alignSelf: 'flex-start',
    backgroundColor: colors.surfaceMuted,
    borderBottomLeftRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
  },
  bariHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 6,
  },
  bariName: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.blueDark,
  },
  provenancePill: {
    backgroundColor: colors.surfaceTeal,
    borderColor: colors.line,
    borderRadius: radii.pill,
    borderWidth: 1,
    flexShrink: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  provenanceText: {
    color: colors.tealDark,
    fontFamily: fonts.semibold,
    fontSize: 10,
  },
  messageText: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
  },
  userMessageText: {
    color: colors.surface,
  },
  bariMessageText: {
    color: colors.ink,
  },
  loadingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  loadingSpinner: {
    marginLeft: 4,
  },
  loadingText: {
    fontFamily: fonts.medium,
    fontSize: 13,
    color: colors.tealDark,
  },
  citationsContainer: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  citationsLabel: {
    fontFamily: fonts.bold,
    fontSize: 10,
    letterSpacing: 0.5,
    color: colors.tealDark,
    marginBottom: 4,
  },
  citationPills: {
    gap: 6,
  },
  citationItem: {
    flexDirection: 'column',
    gap: 4,
  },
  citationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    backgroundColor: colors.surfaceTeal,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.line,
  },
  citationPillActive: {
    backgroundColor: colors.line,
  },
  citationText: {
    fontFamily: fonts.medium,
    fontSize: 11,
    color: colors.tealDark,
  },
  expandedCitationCard: {
    backgroundColor: colors.surface,
    padding: 10,
    borderRadius: radii.sm,
    borderLeftWidth: 3,
    borderLeftColor: colors.teal,
    marginVertical: 4,
  },
  expandedCitationPath: {
    fontFamily: fonts.semibold,
    fontSize: 11,
    color: colors.inkSoft,
    marginBottom: 3,
  },
  expandedCitationText: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.ink,
    lineHeight: 16,
  },
  suggestionRow: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
  },
  suggestionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
  },
  suggestionText: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.blueDark,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.surface,
  },
  textInput: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    color: colors.ink,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radii.pill,
    maxHeight: 80,
    borderWidth: 1,
    borderColor: colors.line,
  },
  sendButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.blue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonDisabled: {
    backgroundColor: colors.surfaceMuted,
  },
  readinessBanner: {
    backgroundColor: colors.warningSurface,
    borderColor: '#efd59f',
    borderRadius: radii.md,
    borderWidth: 1,
    gap: 8,
    marginHorizontal: 16,
    marginVertical: 6,
    maxWidth: '100%',
    padding: 10,
  },
  readinessBannerText: {
    color: '#9a5b09',
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 17,
  },
  groundedFooter: {
    color: colors.muted,
    fontFamily: fonts.regular,
    fontSize: 10,
    paddingBottom: 8,
    paddingHorizontal: 14,
    textAlign: 'center',
  },
});
