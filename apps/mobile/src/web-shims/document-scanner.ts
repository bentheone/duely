// Web stand-in for react-native-document-scanner-plugin: camera scanning is phone-only.
const DocumentScanner = {
  async scanDocument(_?: unknown): Promise<{ scannedImages?: string[]; status?: 'cancel' | 'success' }> {
    return { scannedImages: [], status: 'cancel' };
  },
};
export default DocumentScanner;
