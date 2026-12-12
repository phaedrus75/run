import { Platform } from 'react-native';

// Set to false to restore the previous tools and weight sync without migrating records.
export const JOURNAL_V17 = Platform.OS === 'ios';
