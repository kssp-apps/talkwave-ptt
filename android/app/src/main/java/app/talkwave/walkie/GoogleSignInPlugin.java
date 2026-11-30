package app.talkwave.walkie;

import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetGoogleIdOption;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

/**
 * Native "Sign in with Google" (Credential Manager). Returns a Google ID token for Supabase.
 *
 * One request at a time: a bottom sheet listing every Google account on the phone (returning accounts
 * sign in with one tap). Only if the phone reports no usable account do we open Google's full sign-in
 * screen. A new tap cancels any request that never answered, and every step is reported to the page
 * as a "googleSignInStep" event for Settings → Copy diagnostics.
 */
@CapacitorPlugin(name = "GoogleSignIn")
public class GoogleSignInPlugin extends Plugin {
    private static final String TAG = "TalkwaveGoogle";
    private final Handler main = new Handler(Looper.getMainLooper());
    private CancellationSignal pending;
    private PluginCall pendingCall;

    private void step(String message) {
        Log.i(TAG, message);
        JSObject data = new JSObject();
        data.put("step", message);
        notifyListeners("googleSignInStep", data);
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String clientId = call.getString("serverClientId");
        String nonce = call.getString("nonce");
        if (clientId == null || clientId.isEmpty()) { call.reject("Missing Google client ID."); return; }
        // A previous request that never answered must not block this one.
        if (pending != null) { step("cancelling unanswered request"); pending.cancel(); }
        if (pendingCall != null) { pendingCall.reject("cancelled", "CANCELLED"); pendingCall = null; }
        pendingCall = call;
        if (Boolean.TRUE.equals(call.getBoolean("full", false))) {
            // Second try after the account sheet never answered (seen on Galaxy S25): Google's own sign-in screen instead.
            GetSignInWithGoogleOption.Builder full = new GetSignInWithGoogleOption.Builder(clientId);
            if (nonce != null && !nonce.isEmpty()) full.setNonce(nonce);
            step("full sign-in (retry)");
            request(call, new GetCredentialRequest.Builder().addCredentialOption(full.build()).build(), clientId, nonce, false);
            return;
        }
        GetGoogleIdOption.Builder accounts = new GetGoogleIdOption.Builder()
                .setServerClientId(clientId)
                .setFilterByAuthorizedAccounts(false) // list every Google account on the phone
                .setAutoSelectEnabled(true);          // one tap for a returning account
        if (nonce != null && !nonce.isEmpty()) accounts.setNonce(nonce);
        step("account sheet");
        request(call, new GetCredentialRequest.Builder().addCredentialOption(accounts.build()).build(), clientId, nonce, true);
    }

    private void request(PluginCall call, GetCredentialRequest request, String clientId, String nonce, boolean first) {
        CancellationSignal cancel = new CancellationSignal();
        pending = cancel;
        CredentialManager.create(getContext()).getCredentialAsync(getActivity(), request, cancel, ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse response) {
                        if (pending == cancel) pending = null;
                        if (call != pendingCall) return; // a newer tap took over
                        pendingCall = null;
                        Credential credential = response.getCredential();
                        if (!(credential instanceof CustomCredential)
                                || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            step("unexpected credential type " + credential.getType());
                            call.reject("Google didn't return an account. Try again, or continue with email.");
                            return;
                        }
                        try {
                            GoogleIdTokenCredential google = GoogleIdTokenCredential.createFrom(credential.getData());
                            step("account chosen");
                            JSObject result = new JSObject();
                            result.put("idToken", google.getIdToken());
                            result.put("email", google.getId());
                            result.put("name", google.getDisplayName());
                            call.resolve(result);
                        } catch (Exception e) {
                            step("token read failed: " + e.getClass().getSimpleName());
                            call.reject("Google sign-in failed. Try again, or continue with email.");
                        }
                    }

                    @Override public void onError(GetCredentialException error) {
                        if (pending == cancel) pending = null;
                        if (call != pendingCall) return;
                        step((first ? "account sheet" : "full sign-in") + " error: " + error.getClass().getSimpleName() + " " + String.valueOf(error.getMessage()));
                        if (error instanceof GetCredentialCancellationException) {
                            pendingCall = null;
                            call.reject("cancelled", "CANCELLED");
                            return;
                        }
                        // No usable account in the sheet: open Google's full sign-in screen, after the sheet has closed.
                        if (first && error instanceof NoCredentialException) {
                            main.postDelayed(() -> {
                                if (call != pendingCall) return;
                                GetSignInWithGoogleOption.Builder full = new GetSignInWithGoogleOption.Builder(clientId);
                                if (nonce != null && !nonce.isEmpty()) full.setNonce(nonce);
                                step("full sign-in");
                                request(call, new GetCredentialRequest.Builder().addCredentialOption(full.build()).build(), clientId, nonce, false);
                            }, 400);
                            return;
                        }
                        pendingCall = null;
                        if (error instanceof NoCredentialException) call.reject("No Google account on this phone. Add one in Settings, or continue with email.", "NO_ACCOUNT");
                        else call.reject("Google sign-in failed (" + error.getClass().getSimpleName() + "). Try again, or continue with email.");
                    }
                });
    }

    /** Called from the page when it gives up waiting, so the next tap starts clean. */
    @PluginMethod
    public void cancel(PluginCall call) {
        if (pending != null) pending.cancel();
        pending = null;
        if (pendingCall != null) { pendingCall.reject("cancelled", "CANCELLED"); pendingCall = null; }
        step("cancelled by app");
        call.resolve();
    }

    @PluginMethod
    public void signOut(PluginCall call) {
        CredentialManager.create(getContext()).clearCredentialStateAsync(new androidx.credentials.ClearCredentialStateRequest(),
                new CancellationSignal(), ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<Void, androidx.credentials.exceptions.ClearCredentialException>() {
                    @Override public void onResult(Void v) { call.resolve(); }
                    @Override public void onError(androidx.credentials.exceptions.ClearCredentialException e) { call.resolve(); }
                });
    }
}
