package app.talkwave.walkie;

import android.os.CancellationSignal;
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

/** Native "Sign in with Google" sheet (Credential Manager), like MySplitIt. Returns a Google ID token for Supabase. */
@CapacitorPlugin(name = "GoogleSignIn")
public class GoogleSignInPlugin extends Plugin {
    @PluginMethod
    public void signIn(PluginCall call) {
        String clientId = call.getString("serverClientId");
        String nonce = call.getString("nonce");
        if (clientId == null || clientId.isEmpty()) { call.reject("Missing Google client ID."); return; }
        // Fast path: an account that already signed in to Talkwave is picked automatically
        // (one-tap, no account list). Otherwise fall back to the full Google sheet.
        GetGoogleIdOption.Builder quick = new GetGoogleIdOption.Builder()
                .setServerClientId(clientId).setFilterByAuthorizedAccounts(true).setAutoSelectEnabled(true);
        if (nonce != null && !nonce.isEmpty()) quick.setNonce(nonce);
        request(call, new GetCredentialRequest.Builder().addCredentialOption(quick.build()).build(), clientId, nonce, true);
    }

    private void request(PluginCall call, GetCredentialRequest request, String clientId, String nonce, boolean quick) {
        CredentialManager manager = CredentialManager.create(getContext());
        manager.getCredentialAsync(getActivity(), request, new CancellationSignal(), ContextCompat.getMainExecutor(getContext()),
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse response) {
                        Credential credential = response.getCredential();
                        if (!(credential instanceof CustomCredential)
                                || !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            call.reject("Google didn't return an account.");
                            return;
                        }
                        GoogleIdTokenCredential google = GoogleIdTokenCredential.createFrom(credential.getData());
                        JSObject result = new JSObject();
                        result.put("idToken", google.getIdToken());
                        result.put("email", google.getId());
                        result.put("name", google.getDisplayName());
                        call.resolve(result);
                    }
                    @Override public void onError(GetCredentialException error) {
                        // Quick sheet failed, found no saved account, or the user tapped Cancel
                        // to pick a different account: show the full Google account list.
                        if (quick) {
                            GetSignInWithGoogleOption.Builder full = new GetSignInWithGoogleOption.Builder(clientId);
                            if (nonce != null && !nonce.isEmpty()) full.setNonce(nonce);
                            request(call, new GetCredentialRequest.Builder().addCredentialOption(full.build()).build(), clientId, nonce, false);
                            return;
                        }
                        if (error instanceof GetCredentialCancellationException) call.reject("cancelled", "CANCELLED");
                        else if (error instanceof NoCredentialException) call.reject("No Google account on this phone. Add one in Settings, or continue with email.", "NO_ACCOUNT");
                        else call.reject(error.getMessage() == null ? "Google sign-in failed." : error.getMessage());
                    }
                });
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
