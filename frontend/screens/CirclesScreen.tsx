/**
 * Circles List Screen
 *
 * Shows the user's circles. Tapping one navigates to CircleSpaceScreen.
 * Create and Join stay as lightweight modals.
 */

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  RefreshControl,
  Modal,
  TextInput,
  Alert,
  ActivityIndicator,
  Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors, shadows, radius, spacing, typography } from '../theme/colors';
import { AppHeader } from '../components/AppHeader';
import { JOURNAL_V17 } from '../constants/journal';
import { getToken } from '../services/auth';
import { useAuth } from '../contexts/AuthContext';

import { API_BASE_URL } from '../services/config';

interface Circle {
  id: number;
  name: string;
  invite_code: string;
  member_count: number;
  is_creator: boolean;
  joined_at: string;
}

// Only the legacy drill-down remounts on each visit. The journal tab keeps
// its list in screen state so a new account never inherits the previous list.
let circlesCache: Circle[] | null = null;

function buttonProps(label?: string) {
  return JOURNAL_V17 ? { accessibilityRole: 'button' as const, accessibilityLabel: label } : {};
}

export function CirclesScreen({ navigation }: any) {
  const { logout } = useAuth();
  const [circles, setCircles] = useState<Circle[]>(circlesCache ?? []);
  const [loading, setLoading] = useState(circlesCache === null);
  const [refreshing, setRefreshing] = useState(false);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showJoinModal, setShowJoinModal] = useState(false);

  const [newCircleName, setNewCircleName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchCircles = useCallback(async () => {
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/circles`, {
        headers: { 'Authorization': `Bearer ${token}` },
      });
      if (response.ok) {
        const data = await response.json();
        if (!JOURNAL_V17) circlesCache = data;
        setCircles(data);
      } else if (response.status === 401) {
        Alert.alert('Session Expired', 'Please log in again.', [
          { text: 'OK', onPress: () => logout() },
        ]);
      }
    } catch (error) {
      console.error('Failed to fetch circles:', error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [logout]);

  useFocusEffect(
    useCallback(() => {
      fetchCircles();
    }, [fetchCircles])
  );

  const shareInviteCode = async (code: string, name: string) => {
    try {
      await Share.share({
        message: `Join my running circle "${name}" on ZenRun!\n\nInvite code: ${code}`,
      });
    } catch {}
  };

  const handleCreateCircle = async () => {
    if (!newCircleName.trim()) {
      Alert.alert('Error', 'Please enter a circle name');
      return;
    }
    setIsSubmitting(true);
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/circles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ name: newCircleName.trim() }),
      });
      if (response.ok) {
        const data = await response.json();
        setShowCreateModal(false);
        setNewCircleName('');
        fetchCircles();
        Alert.alert(
          'Circle Created',
          `Share this code with friends:\n\n${data.invite_code}`,
          [
            { text: 'Share', onPress: () => shareInviteCode(data.invite_code, data.name) },
            { text: 'Done' },
          ]
        );
      } else {
        const error = await response.json();
        Alert.alert('Error', error.detail || 'Failed to create circle');
      }
    } catch {
      Alert.alert('Error', 'Failed to create circle');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleJoinCircle = async () => {
    if (!inviteCode.trim()) {
      Alert.alert('Error', 'Please enter an invite code');
      return;
    }
    setIsSubmitting(true);
    try {
      const token = await getToken();
      const response = await fetch(`${API_BASE_URL}/circles/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ invite_code: inviteCode.trim() }),
      });
      if (response.ok) {
        const data = await response.json();
        setShowJoinModal(false);
        setInviteCode('');
        fetchCircles();
        Alert.alert('Welcome!', data.message);
      } else {
        const error = await response.json();
        Alert.alert('Error', error.detail || 'Failed to join circle');
      }
    } catch {
      Alert.alert('Error', 'Failed to join circle');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SafeAreaView style={styles.container} edges={JOURNAL_V17 ? ['top'] : undefined}>
      {JOURNAL_V17 && <AppHeader />}
      <View style={[styles.header, JOURNAL_V17 && styles.wrap]}>
        <Text style={styles.title}>Circles</Text>
        <View style={styles.headerButtons}>
          <TouchableOpacity {...buttonProps('Join circle')} style={styles.headerButton} onPress={() => setShowJoinModal(true)}>
            <Ionicons name="enter-outline" size={24} color={colors.primary} />
          </TouchableOpacity>
          <TouchableOpacity
            {...buttonProps('Create circle')}
            style={[styles.headerButton, styles.createButton]}
            onPress={() => setShowCreateModal(true)}
          >
            <Ionicons name="add" size={24} color={colors.surface} />
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        style={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchCircles(); }} />}
      >
        {loading ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginTop: 50 }} />
        ) : circles.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyEmoji}>🌿</Text>
            <Text style={styles.emptyTitle}>No Circles Yet</Text>
            <Text style={styles.emptyText}>
              Run alongside friends. Create a circle or join one with an invite code.
            </Text>
            <View style={[styles.emptyButtons, JOURNAL_V17 && styles.wrapActions]}>
              <TouchableOpacity {...buttonProps()} style={styles.emptyButton} onPress={() => setShowCreateModal(true)}>
                <Text style={styles.emptyButtonText}>{JOURNAL_V17 ? 'Create circle' : 'Create Circle'}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                {...buttonProps()}
                style={[styles.emptyButton, styles.emptyButtonSecondary]}
                onPress={() => setShowJoinModal(true)}
              >
                <Text style={[styles.emptyButtonText, styles.emptyButtonTextSecondary]}>{JOURNAL_V17 ? 'Join circle' : 'Join Circle'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          circles.map(circle => (
            <TouchableOpacity
              key={circle.id}
              {...buttonProps()}
              style={[styles.circleCard, shadows.small]}
              onPress={() => navigation.navigate('CircleSpace', { circleId: circle.id, circleName: circle.name })}
            >
              <View style={styles.circleInfo}>
                <Text style={styles.circleName}>{circle.name}</Text>
                <Text style={styles.circleMeta}>
                  {circle.member_count} member{circle.member_count !== 1 ? 's' : ''}
                  {circle.is_creator && ' · Creator'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={24} color={colors.textSecondary} />
            </TouchableOpacity>
          ))
        )}
      </ScrollView>

      {/* Create Circle Modal */}
      <Modal visible={showCreateModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setShowCreateModal(false)}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <TouchableOpacity {...buttonProps('Close')} onPress={() => setShowCreateModal(false)}>
              <Ionicons name="close" size={28} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.modalTitle}>Create Circle</Text>
            <View style={{ width: 28 }} />
          </View>
          <View style={styles.modalContent}>
            <Text style={styles.modalEmoji}>🌿</Text>
            <Text style={styles.modalSubtitle}>Create a circle and share the invite code with friends to run together.</Text>
            <TextInput
              style={styles.textInput}
              value={newCircleName}
              onChangeText={setNewCircleName}
              placeholder="Circle name (e.g., Morning Runners)"
              placeholderTextColor={colors.textLight}
              maxLength={30}
            />
            <TouchableOpacity {...buttonProps('Create circle')} style={[styles.submitButton, isSubmitting && styles.buttonDisabled]} onPress={handleCreateCircle} disabled={isSubmitting}>
              {isSubmitting ? <ActivityIndicator color={colors.surface} /> : <Text style={styles.submitButtonText}>Create Circle</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Join Circle Modal */}
      <Modal visible={showJoinModal} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setShowJoinModal(false)}>
        <View style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <TouchableOpacity {...buttonProps('Close')} onPress={() => setShowJoinModal(false)}>
              <Ionicons name="close" size={28} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.modalTitle}>Join Circle</Text>
            <View style={{ width: 28 }} />
          </View>
          <View style={styles.modalContent}>
            <Text style={styles.modalEmoji}>🤝</Text>
            <Text style={styles.modalSubtitle}>Enter the invite code shared by a friend to join their circle.</Text>
            <TextInput
              style={[styles.textInput, styles.codeInput]}
              value={inviteCode}
              onChangeText={(text) => setInviteCode(text.toUpperCase())}
              placeholder="INVITE CODE"
              placeholderTextColor={colors.textLight}
              autoCapitalize="characters"
              maxLength={10}
            />
            <TouchableOpacity {...buttonProps('Join circle')} style={[styles.submitButton, isSubmitting && styles.buttonDisabled]} onPress={handleJoinCircle} disabled={isSubmitting}>
              {isSubmitting ? <ActivityIndicator color={colors.surface} /> : <Text style={styles.submitButtonText}>Join Circle</Text>}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  title: {
    fontSize: typography.sizes.xxl,
    fontWeight: typography.weights.bold,
    color: colors.text,
  },
  headerButtons: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  headerButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.surface,
    justifyContent: 'center',
    alignItems: 'center',
  },
  createButton: {
    backgroundColor: colors.primary,
  },
  content: {
    flex: 1,
    paddingHorizontal: spacing.lg,
  },
  emptyState: {
    alignItems: 'center',
    paddingTop: 60,
    paddingHorizontal: spacing.xl,
  },
  emptyEmoji: {
    fontSize: 64,
    marginBottom: spacing.lg,
  },
  emptyTitle: {
    fontSize: typography.sizes.xl,
    fontWeight: typography.weights.bold,
    color: colors.text,
    marginBottom: spacing.sm,
  },
  emptyText: {
    fontSize: typography.sizes.md,
    color: colors.textSecondary,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: spacing.xl,
  },
  emptyButtons: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  wrap: { flexWrap: 'wrap' },
  wrapActions: { flexWrap: 'wrap', justifyContent: 'center' },
  emptyButton: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
  },
  emptyButtonSecondary: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  emptyButtonText: {
    fontSize: typography.sizes.md,
    fontWeight: typography.weights.bold,
    color: colors.surface,
  },
  emptyButtonTextSecondary: {
    color: colors.primary,
  },
  circleCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.md,
  },
  circleInfo: {
    flex: 1,
  },
  circleName: {
    fontSize: typography.sizes.lg,
    fontWeight: typography.weights.bold,
    color: colors.text,
    marginBottom: 4,
  },
  circleMeta: {
    fontSize: typography.sizes.sm,
    color: colors.textSecondary,
  },
  modalContainer: {
    flex: 1,
    backgroundColor: colors.background,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: spacing.lg,
    paddingTop: spacing.xl,
    borderBottomWidth: 1,
    borderBottomColor: colors.surface,
  },
  modalTitle: {
    fontSize: typography.sizes.lg,
    fontWeight: typography.weights.bold,
    color: colors.text,
  },
  modalContent: {
    flex: 1,
    padding: spacing.lg,
  },
  modalEmoji: {
    fontSize: 64,
    textAlign: 'center',
    marginBottom: spacing.lg,
  },
  modalSubtitle: {
    fontSize: typography.sizes.md,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
    lineHeight: 22,
  },
  textInput: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    padding: spacing.lg,
    fontSize: typography.sizes.md,
    color: colors.text,
    marginBottom: spacing.lg,
  },
  codeInput: {
    textAlign: 'center',
    fontSize: typography.sizes.xl,
    fontWeight: typography.weights.bold,
    letterSpacing: 4,
  },
  submitButton: {
    backgroundColor: colors.primary,
    paddingVertical: spacing.lg,
    borderRadius: radius.md,
    alignItems: 'center',
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  submitButtonText: {
    fontSize: typography.sizes.md,
    fontWeight: typography.weights.bold,
    color: colors.surface,
  },
});
