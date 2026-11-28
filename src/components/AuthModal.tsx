import React, { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  X,
  Mail,
  Lock,
  User as UserIcon,
  LogIn,
  UserPlus,
  KeyRound,
  AlertCircle,
  CheckCircle2,
  Cloud,
} from 'lucide-react';

export type AuthModalMode = 'login' | 'signup' | 'reset';

interface AuthModalProps {
  isOpen: boolean;
  initialMode?: AuthModalMode;
  onClose: () => void;
}

export const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  initialMode = 'login',
  onClose,
}) => {
  const { isConfigured, signInWithEmail, signUpWithEmail, signInWithGoogle, sendPasswordReset } =
    useAuth();

  const [mode, setMode] = useState<AuthModalMode>(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const switchMode = (nextMode: AuthModalMode) => {
    setMode(nextMode);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg(null);
    setInfoMsg(null);

    if (!email.trim()) {
      setErrorMsg('Lütfen e-posta adresinizi girin.');
      return;
    }

    if (mode === 'reset') {
      setBusy(true);
      try {
        await sendPasswordReset(email);
        setInfoMsg(
          'Bu e-posta adresiyle kayıtlı bir hesap varsa şifre sıfırlama bağlantısı gönderildi. Gelen kutunuzu ve spam klasörünü kontrol edin.'
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Sıfırlama e-postası gönderilemedi.');
      } finally {
        setBusy(false);
      }
      return;
    }

    if (password.length < 6) {
      setErrorMsg('Şifre en az 6 karakter olmalıdır.');
      return;
    }

    if (mode === 'signup' && name.trim().length < 2) {
      setErrorMsg('Lütfen en az 2 harfli bir isim veya takma ad girin.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'login') {
        await signInWithEmail(email, password);
      } else {
        await signUpWithEmail(name, email, password);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'İşlem başarısız oldu.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogle = async () => {
    if (busy) return;
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      await signInWithGoogle();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google ile giriş yapılamadı.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="relative w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl text-slate-100">
        <button
          type="button"
          onClick={onClose}
          aria-label="Pencereyi Kapat"
          className="absolute right-4 top-4 rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white transition"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Header */}
        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400">
            <Cloud className="h-5 w-5" />
          </div>
          <div>
            <h2 id="auth-modal-title" className="text-base font-black text-white">
              {mode === 'login'
                ? 'Hesabına Giriş Yap'
                : mode === 'signup'
                  ? 'Ücretsiz Hesap Oluştur'
                  : 'Şifre Sıfırlama'}
            </h2>
            <p className="text-xs text-slate-400">
              Hata defterin ve analizlerin tüm cihazlarında güvende kalır.
            </p>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-950 p-1 border border-slate-800 mb-4">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`rounded-lg py-1.5 text-xs font-bold transition ${
              mode === 'login'
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Giriş Yap
          </button>
          <button
            type="button"
            onClick={() => switchMode('signup')}
            className={`rounded-lg py-1.5 text-xs font-bold transition ${
              mode === 'signup'
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Kayıt Ol
          </button>
          <button
            type="button"
            onClick={() => switchMode('reset')}
            className={`rounded-lg py-1.5 text-xs font-bold transition ${
              mode === 'reset'
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Şifre Sıfırla
          </button>
        </div>

        {/* Unconfigured warning */}
        {!isConfigured && (
          <div className="mb-4 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 leading-relaxed">
            <strong className="block font-bold text-amber-300 mb-1">
              Bulut hesabı henüz etkinleştirilmedi
            </strong>
            Bu kurulumda Firebase proje anahtarları (<code className="text-amber-100">.env.local</code>)
            tanımlı değil. Şu an tüm çalışmaların yerel misafir modunda tarayıcına kaydediliyor;
            ücretsiz Firebase (Spark) yapılandırması eklendiğinde bulut girişi otomatik aktif olur.
          </div>
        )}

        {errorMsg && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {infoMsg && (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
            <span>{infoMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          {mode === 'signup' && (
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">
                İsim / Kullanıcı Adı
              </label>
              <div className="relative">
                <UserIcon className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Örn: Necdet"
                  disabled={!isConfigured || busy}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-600 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold text-slate-300 mb-1">
              E-posta Adresi
            </label>
            <div className="relative">
              <Mail className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ornek@mail.com"
                autoComplete="email"
                disabled={!isConfigured || busy}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-600 focus:border-amber-400 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>

          {mode !== 'reset' && (
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">Şifre</label>
              <div className="relative">
                <Lock className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="En az 6 karakter"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  disabled={!isConfigured || busy}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-600 focus:border-amber-400 focus:outline-none disabled:opacity-50"
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={!isConfigured || busy}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-400 px-4 py-2.5 text-xs font-black text-amber-950 transition disabled:opacity-45 disabled:cursor-not-allowed"
          >
            {mode === 'login' && <LogIn className="h-4 w-4" />}
            {mode === 'signup' && <UserPlus className="h-4 w-4" />}
            {mode === 'reset' && <KeyRound className="h-4 w-4" />}
            <span>
              {busy
                ? 'İşleniyor...'
                : mode === 'login'
                  ? 'Giriş Yap'
                  : mode === 'signup'
                    ? 'Hesap Oluştur'
                    : 'Sıfırlama Bağlantısı Gönder'}
            </span>
          </button>
        </form>

        {mode !== 'reset' && (
          <>
            <div className="my-4 flex items-center gap-3 text-[11px] text-slate-500">
              <div className="h-px flex-1 bg-slate-800" />
              <span>veya</span>
              <div className="h-px flex-1 bg-slate-800" />
            </div>

            <button
              type="button"
              onClick={handleGoogle}
              disabled={!isConfigured || busy}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2.5 text-xs font-bold text-slate-100 transition disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-white text-[10px] font-black text-slate-900">
                G
              </span>
              <span>Google ile Devam Et</span>
            </button>
          </>
        )}

        <p className="mt-4 text-[11px] text-slate-500 text-center">
          Giriş yaptığında misafir oturumundaki mevcut hataların otomatik olarak hesabına aktarılır.
        </p>
      </div>
    </div>
  );
};
