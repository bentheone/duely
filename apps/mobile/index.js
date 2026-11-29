// Custom entry: expo-router + the Android widget headless task handler (§11.3 #12).
import 'expo-router/entry';
import { registerWidgetTaskHandler } from 'react-native-android-widget';
import { widgetTaskHandler } from './src/widgets/task-handler';
// Notification buttons that don't open the app ("No", "Missed it") run here, even when it's closed.
import './src/lib/notificationActions';

registerWidgetTaskHandler(widgetTaskHandler);
