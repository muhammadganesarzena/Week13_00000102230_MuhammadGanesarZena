import { Ionicons } from "@expo/vector-icons";
import { CameraType, CameraView, useCameraPermissions } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Platform,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { STORAGE_BUCKET, supabase, TABLE_NAME } from "../../lib/supabase";

// ── Notifikasi handler ──────────────────────────────────────────
// BARU - tambah shouldShowBanner & shouldShowList
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

type AppState = "idle" | "camera" | "preview";

export default function GeoCaptureScreen() {
  const [appState, setAppState] = useState<AppState>("idle");
  const [capturedUri, setCapturedUri] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [successCount, setSuccessCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [facing, setFacing] = useState<CameraType>("back");
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);

  useEffect(() => {
    setupNotifications();
  }, []);

  async function setupNotifications() {
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") return;

    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", {
        name: "GeoCapture",
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: "#3b82f6",
      });
    }
  }
  async function sendNotification(
    lat: number,
    lng: number,
    success: number,
    failed: number,
  ) {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "📤 Firebase Transfer Status",
        body:
          `Success : ${success}\n` +
          `Failed  : ${failed}\n\n` +
          `Latitude : ${lat.toFixed(7)}\n` +
          `Longitude : ${lng.toFixed(7)}`,
        sound: true,
      },
      trigger: null,
    });
  }

  async function sendErrorNotification(msg: string) {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: "❌ Upload Gagal",
        body: msg,
        sound: true,
      },
      trigger: null,
    });
  }

  // ── Buka kamera ─────────────────────────────────────────────
  async function openCamera() {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) {
        Alert.alert("Izin Kamera", "Akses kamera diperlukan.");
        return;
      }
    }
    setAppState("camera");
  }

  // ── Ambil foto ───────────────────────────────────────────────
  async function takePicture() {
    if (!cameraRef.current) return;
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8 });
      if (photo?.uri) {
        setCapturedUri(photo.uri);
        setAppState("preview");
      }
    } catch {
      Alert.alert("Error", "Gagal mengambil foto.");
    }
  }

  // ── Upload ke Supabase ───────────────────────────────────────
  async function handleUpload() {
    if (!capturedUri) return;
    setUploading(true);

    try {
      // 1. Izin lokasi
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Izin Lokasi", "Akses lokasi diperlukan.");
        setUploading(false);
        return;
      }

      // 2. Ambil GPS
      const loc = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      });
      const { latitude, longitude } = loc.coords;

      // 3. Baca file sebagai base64
      // BARU
      const base64 = await FileSystem.readAsStringAsync(capturedUri, {
        encoding: "base64",
      });

      // 4. Konversi ke Uint8Array
      const byteChars = atob(base64);
      const byteArr = new Uint8Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteArr[i] = byteChars.charCodeAt(i);
      }

      // 5. Upload foto ke Storage
      const fileName = `capture_${Date.now()}.jpg`;
      const filePath = `public/${fileName}`;

      const { error: storageErr } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(filePath, byteArr, { contentType: "image/jpeg" });

      if (storageErr) {
        setFailedCount((prev) => prev + 1);
        throw new Error(`Storage: ${storageErr.message}`);
      }

      setSuccessCount((prev) => prev + 1);

      // 6. Ambil public URL
      const { data: urlData } = supabase.storage
        .from(STORAGE_BUCKET)
        .getPublicUrl(filePath);

      // 7. Simpan ke tabel database
      const { error: dbErr } = await supabase.from(TABLE_NAME).insert({
        photo_url: urlData.publicUrl,
        latitude,
        longitude,
        captured_at: new Date().toISOString(),
      });

      if (dbErr) {
        setFailedCount((prev) => prev + 1);
        throw new Error(`Database: ${dbErr.message}`);
      }

      setSuccessCount((prev) => prev + 1);

      // 8. Kirim notifikasi sukses
      await sendNotification(
        latitude,
        longitude,
        successCount + 2,
        failedCount,
      );
      Alert.alert(
        "✅ Berhasil!",
        `Foto berhasil diupload!\n\nLat: ${latitude.toFixed(7)}\nLng: ${longitude.toFixed(7)}`,
        [{ text: "OK", onPress: resetState }],
      );
    } catch (err: any) {
      await sendErrorNotification(err.message || "Terjadi kesalahan");
      Alert.alert("❌ Gagal", err.message || "Terjadi kesalahan.");
    } finally {
      setUploading(false);
    }
  }

  function resetState() {
    setCapturedUri(null);
    setAppState("idle");
  }

  // ── TAMPILAN KAMERA ──────────────────────────────────────────
  if (appState === "camera") {
    return (
      <View style={styles.cameraContainer}>
        <StatusBar barStyle="light-content" />
        <CameraView ref={cameraRef} style={styles.camera} facing={facing}>
          <SafeAreaView style={styles.cameraHeader}>
            <TouchableOpacity onPress={resetState}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() =>
                setFacing((f) => (f === "back" ? "front" : "back"))
              }
            >
              <Ionicons name="camera-reverse" size={30} color="#fff" />
            </TouchableOpacity>
          </SafeAreaView>

          <View style={styles.shutterRow}>
            <TouchableOpacity onPress={takePicture} style={styles.shutterOuter}>
              <View style={styles.shutterInner} />
            </TouchableOpacity>
          </View>
        </CameraView>
      </View>
    );
  }

  // ── PREVIEW FOTO ─────────────────────────────────────────────
  if (appState === "preview" && capturedUri) {
    return (
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="light-content" />
        <Text style={styles.screenTitle}>Preview Foto</Text>
        <Image
          source={{ uri: capturedUri }}
          style={styles.preview}
          resizeMode="cover"
        />

        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.retakeBtn}
            onPress={() => setAppState("camera")}
            disabled={uploading}
          >
            <Ionicons name="camera-outline" size={20} color="#fff" />
            <Text style={styles.retakeBtnText}>Ulangi</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.uploadBtn, uploading && styles.btnDisabled]}
            onPress={handleUpload}
            disabled={uploading}
          >
            {uploading ? (
              <>
                <ActivityIndicator color="#fff" size="small" />
                <Text style={styles.uploadBtnText}>Mengupload...</Text>
              </>
            ) : (
              <>
                <Ionicons name="cloud-upload" size={20} color="#fff" />
                <Text style={styles.uploadBtnText}>Upload</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // ── LAYAR UTAMA ───────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" />

      <View style={styles.header}>
        <Ionicons name="location" size={26} color="#3b82f6" />
        <Text style={styles.headerTitle}>GeoCapture</Text>
      </View>

      <View style={styles.emptyPreview}>
        <Ionicons name="image-outline" size={56} color="#334155" />
        <Text style={styles.emptyText}>No image captured</Text>
        <Text style={styles.emptySubtext}>
          Tekan Capture untuk mengambil foto beserta koordinat lokasi
        </Text>
      </View>

      <View style={styles.actionRow}>
        <TouchableOpacity style={styles.captureBtn} onPress={openCamera}>
          <Ionicons name="camera" size={22} color="#fff" />
          <Text style={styles.captureBtnText}>Capture</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.galleryBtn}
          onPress={() =>
            Alert.alert("Info", "Ambil foto dulu menggunakan tombol Capture.")
          }
        >
          <Ionicons name="cloud-upload-outline" size={22} color="#94a3b8" />
          <Text style={styles.galleryBtnText}>Upload</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0f172a" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 8,
  },
  headerTitle: { fontSize: 22, fontWeight: "700", color: "#f1f5f9" },
  emptyPreview: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    margin: 16,
    borderRadius: 16,
    backgroundColor: "#0d1b2e",
    borderWidth: 1,
    borderColor: "#1e293b",
    gap: 12,
  },
  emptyText: { color: "#475569", fontSize: 16, fontWeight: "500" },
  emptySubtext: {
    color: "#334155",
    fontSize: 13,
    textAlign: "center",
    paddingHorizontal: 32,
    lineHeight: 19,
  },
  actionRow: {
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 20,
    paddingTop: 12,
  },
  captureBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#3b82f6",
    paddingVertical: 16,
    borderRadius: 14,
  },
  captureBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  galleryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#1e293b",
    paddingVertical: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#334155",
  },
  galleryBtnText: { color: "#94a3b8", fontSize: 16, fontWeight: "600" },

  // Kamera
  cameraContainer: { flex: 1, backgroundColor: "#000" },
  camera: { flex: 1, justifyContent: "space-between" },
  cameraHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  cancelText: { color: "#fff", fontSize: 17 },
  shutterRow: { alignItems: "center", paddingBottom: 40 },
  shutterOuter: {
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 4,
    borderColor: "#fff",
    justifyContent: "center",
    alignItems: "center",
  },
  shutterInner: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: "#fff",
  },

  // Preview
  screenTitle: {
    color: "#f1f5f9",
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
    paddingVertical: 14,
  },
  preview: { flex: 1, marginHorizontal: 16, borderRadius: 16 },
  retakeBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#1e293b",
    paddingVertical: 15,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#334155",
  },
  retakeBtnText: { color: "#fff", fontSize: 15, fontWeight: "600" },
  uploadBtn: {
    flex: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#2563eb",
    paddingVertical: 15,
    borderRadius: 14,
  },
  uploadBtnText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  btnDisabled: { opacity: 0.6 },
});
