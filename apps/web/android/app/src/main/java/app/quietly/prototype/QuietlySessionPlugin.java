package app.quietly.prototype;

import android.content.pm.ApplicationInfo;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

@CapacitorPlugin(name = "QuietlySession")
public class QuietlySessionPlugin extends Plugin {
    private static final String ALIAS = "quietly-session";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;
    private static final String TOKEN_FORMAT = "[A-Za-z0-9_-]{43}";

    private String apiOrigin() {
        String origin = getConfig().getString("apiOrigin", "");
        boolean debug = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (debug && origin.equals("http://127.0.0.1:3001")) return origin;
        URI uri = URI.create(origin);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || "localhost".equalsIgnoreCase(uri.getHost())
            || uri.getUserInfo() != null || !uri.getPath().isEmpty() || uri.getQuery() != null || uri.getFragment() != null) {
            throw new IllegalStateException("Invalid Android API origin");
        }
        return origin;
    }

    private AtomicFile file() {
        return new AtomicFile(new File(getContext().getNoBackupFilesDir(), ALIAS));
    }

    private KeyStore keys() throws GeneralSecurityException, IOException {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    private SecretKey key(boolean create) throws GeneralSecurityException, IOException {
        SecretKey existing = (SecretKey) keys().getKey(ALIAS, null);
        if (existing != null || !create) return existing;
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
        return generator.generateKey();
    }

    private void erase() throws GeneralSecurityException, IOException {
        keys().deleteEntry(ALIAS);
        file().delete();
    }

    @PluginMethod
    public synchronized void load(PluginCall call) {
        try {
            String origin = apiOrigin();
            JSObject result = new JSObject().put("apiOrigin", origin);
            try {
                byte[] bytes = file().readFully();
                if (bytes.length != IV_BYTES + 43 + TAG_BITS / 8) throw new GeneralSecurityException();
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES));
                cipher.updateAAD(origin.getBytes(StandardCharsets.UTF_8));
                String token = new String(cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES), StandardCharsets.UTF_8);
                if (!token.matches(TOKEN_FORMAT)) throw new GeneralSecurityException();
                result.put("token", token);
            } catch (FileNotFoundException absent) {
                // This installation has no stored session.
            } catch (GeneralSecurityException corrupted) {
                erase();
            }
            call.resolve(result);
        } catch (Exception failure) {
            call.reject("Could not open Android session storage.");
        }
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        String token = call.getString("token");
        if (token == null || !token.matches(TOKEN_FORMAT)) {
            call.reject("Invalid session.");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            cipher.updateAAD(apiOrigin().getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();
            if (iv.length != IV_BYTES) throw new GeneralSecurityException();
            byte[] ciphertext = cipher.doFinal(token.getBytes(StandardCharsets.UTF_8));
            byte[] bytes = ByteBuffer.allocate(iv.length + ciphertext.length).put(iv).put(ciphertext).array();
            AtomicFile file = file();
            FileOutputStream out = file.startWrite();
            try {
                out.write(bytes);
            } catch (IOException failure) {
                file.failWrite(out);
                throw failure;
            }
            file.finishWrite(out);
            if (!Arrays.equals(bytes, file.readFully())) throw new IOException();
            call.resolve();
        } catch (Exception failure) {
            call.reject("Could not save the Android session.");
        }
    }

    @PluginMethod
    public synchronized void clear(PluginCall call) {
        try {
            erase();
            call.resolve();
        } catch (Exception failure) {
            call.reject("Could not clear the Android session.");
        }
    }
}
