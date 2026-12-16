// Android owns a headless task per foreground-service run. Other platforms
// use the library's normal lifecycle, including its iOS expiration callback.
export { default } from 'react-native-background-actions';
