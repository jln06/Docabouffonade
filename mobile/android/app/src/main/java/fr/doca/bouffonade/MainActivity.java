package fr.doca.bouffonade;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onPause() {
        super.onPause();
        // La WebView écrit les cookies en différé : sans cela, fermer l'appli peut perdre la session.
        CookieManager.getInstance().flush();
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // La WebView ne télécharge rien seule : les mises à jour sont confiées au navigateur.
        bridge.getWebView().setDownloadListener((url, userAgent, disposition, mimeType, length) -> {
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
            } catch (ActivityNotFoundException ignored) {
                // Aucun navigateur installé.
            }
        });
    }
}
