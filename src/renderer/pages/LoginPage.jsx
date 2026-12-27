import ThemeToggle from '../components/common/ThemeToggle';
import React, { useState, useEffect } from 'react';
import useStore from '../store/useStore';
import { Lock, User, LogIn, ShieldCheck, Eye, EyeOff, Database, ArrowLeft } from 'lucide-react';
import logo from '../assets/logo.png';

const DEFAULT_PASSWORDS = { superadmin: 'superadmin', admin: 'admin123' };

export default function LoginPage() {
  const { setUser, addToast, setShowLanding, showConfirm } = useStore();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [loading, setLoading] = useState(false);
  const [isRegister, setIsRegister] = useState(false);
  const [regForm, setRegForm] = useState({ username: '', fullName: '', password: '', confirm: '' });

  // The password is remembered for normal users only, and only encrypted by the desktop app.
  // In a browser just the username is kept; the browser's own password manager can do the rest.
  const rememberLogin = async (name, pass, role) => {
    const entry = { u: name, role };
    if (role !== 'Admin' && role !== 'Super Admin' && window.kadal.auth.protectPassword) {
      const res = await window.kadal.auth.protectPassword(pass);
      if (res?.success && res.data) entry.e = res.data;
    }
    localStorage.setItem('remembered_login', JSON.stringify(entry));
  };

  // Autofill logic for Remember Me
  useEffect(() => {
    const fill = async () => {
      let saved;
      try { saved = JSON.parse(localStorage.getItem('remembered_login')); } catch (e) {}
      if (!saved?.u) return;
      setUsername(saved.u);
      if (saved.role === 'Admin' || saved.role === 'Super Admin') return;
      setRememberMe(true);
      if (saved.p) {
        // Saved as plain text by an older version: use it once more, then store it encrypted
        setPassword(saved.p);
        await rememberLogin(saved.u, saved.p, saved.role);
      } else if (saved.e && window.kadal.auth.revealPassword) {
        const res = await window.kadal.auth.revealPassword(saved.e);
        if (res?.success && res.data) setPassword(res.data);
      }
    };
    fill().catch(() => {});
  }, []);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (!username || !password) {
      addToast('error', 'Please enter username and password');
      return;
    }

    setLoading(true);
    try {
      const res = await window.kadal.auth.login(username, password);
      if (res.success) {
        const user = res.data.user;
        setUser(user);
        
        if (rememberMe) {
          await rememberLogin(username, password, user.roleName).catch(() => {});
        } else {
          localStorage.removeItem('remembered_login');
        }

        addToast('success', `Welcome back, ${user.fullName}!`);
        // The passwords every new database starts with
        if (DEFAULT_PASSWORDS[username.trim().toLowerCase()] === password) {
          showConfirm({
            title: 'Change this password',
            message: 'This account still uses the password that every new KADAL database starts with. Anyone who knows it can log in as an administrator.\n\nPlease set a new password in Settings > Users.',
            type: 'warning',
            confirmText: 'OK',
            hideCancel: true,
          });
        }
      } else {
        addToast('error', res.error || 'Invalid credentials');
      }
    } catch (err) {
      addToast('error', 'An error occurred during login');
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    if (!regForm.username || !regForm.fullName || !regForm.password) {
      addToast('error', 'All fields are required');
      return;
    }
    if (regForm.password !== regForm.confirm) {
      addToast('error', 'Passwords do not match');
      return;
    }

    setLoading(true);
    try {
      const res = await window.kadal.auth.register(regForm.username, regForm.password, regForm.fullName);
      if (res.success) {
        addToast('success', 'Registration successful! Please wait for Admin approval.');
        setIsRegister(false);
      } else {
        addToast('error', res.error);
      }
    } catch (err) {
      addToast('error', 'Failed to register');
    } finally {
      setLoading(false);
    }
  };

  const [version, setVersion] = useState('');
  const [supabaseUrl, setSupabaseUrl] = useState('');

  useEffect(() => {
    window.kadal.system.getVersion().then(res => {
      if (res.success) setVersion(res.data);
    });
    window.kadal.settings.getAll().then(res => {
      if (res?.success && res.data.supabase_url) {
        setSupabaseUrl(res.data.supabase_url);
      }
    });
  }, []);

  const handleReconfigureCloud = async () => {
    await window.kadal.settings.setBulk({ supabase_url: '', supabase_key: '' });
    window.location.reload();
  };

  return (
    <div className="login-wrapper">
      <ThemeToggle className="theme-toggle-floating" />
      <div className="login-bg-elements">
        <div className="floating-shape shape-1"></div>
        <div className="floating-shape shape-2"></div>
        <div className="floating-shape shape-3"></div>
      </div>

      <div className="login-card-container">
        <div className="login-card-glass">
          <button 
            type="button" 
            onClick={() => setShowLanding(true)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '100px',
              padding: '6px 14px',
              color: 'var(--aurora-1)',
              fontSize: '12px',
              fontWeight: 500,
              cursor: 'pointer',
              marginBottom: '14px',
              alignSelf: 'flex-start',
              transition: 'all 0.2s ease'
            }}
            title="Return to Landing Page Slideshow"
          >
            <ArrowLeft size={14} />
            <span>Back to Home</span>
          </button>

          <div className="login-header">
            <div className="brand-icon-wrapper">
              <img src={logo} alt="KADAL Logo" className="brand-icon" />
            </div>
            <div className="brand-text">
              <h1> KADAL </h1>
              <span>Inventory Management</span>
            </div>
          </div>

          <div className="login-welcome">
            <h2>{isRegister ? 'Create Account' : 'Welcome Back'}</h2>
            <p>{isRegister ? 'Enter your details to register a new account' : 'Please enter your credentials to access your dashboard'}</p>
          </div>

          <form className="login-form-modern" onSubmit={isRegister ? handleRegister : handleLogin}>
            {isRegister ? (
              <>
                <div className="input-group-modern">
                  <label>Full Name</label>
                  <div className="input-wrapper-modern">
                    <ShieldCheck size={18} className="input-icon" />
                    <input
                      type="text"
                      placeholder="John Doe"
                      value={regForm.fullName}
                      onChange={(e) => setRegForm({ ...regForm, fullName: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="input-group-modern">
                  <label>Username</label>
                  <div className="input-wrapper-modern">
                    <User size={18} className="input-icon" />
                    <input
                      type="text"
                      placeholder="johndoe"
                      value={regForm.username}
                      onChange={(e) => setRegForm({ ...regForm, username: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="input-group-modern">
                  <label>Password</label>
                  <div className="input-wrapper-modern">
                    <Lock size={18} className="input-icon" />
                    <input
                      type="password"
                      placeholder="••••••••"
                      value={regForm.password}
                      onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                      required
                    />
                  </div>
                </div>

                <div className="input-group-modern">
                  <label>Confirm Password</label>
                  <div className="input-wrapper-modern">
                    <Lock size={18} className="input-icon" />
                    <input
                      type="password"
                      placeholder="••••••••"
                      value={regForm.confirm}
                      onChange={(e) => setRegForm({ ...regForm, confirm: e.target.value })}
                      required
                    />
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="input-group-modern">
                  <label>Username</label>
                  <div className="input-wrapper-modern">
                    <User size={18} className="input-icon" />
                    <input
                      type="text"
                      placeholder="admin"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoFocus
                    />
                  </div>
                </div>

                <div className="input-group-modern">
                  <label>Password</label>
                  <div className="input-wrapper-modern">
                    <Lock size={18} className="input-icon" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button 
                      type="button" 
                      className="password-toggle"
                      onClick={() => setShowPassword(!showPassword)}
                      tabIndex="-1"
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>

                <div className="login-options">
                  <label className="remember-me">
                    <input 
                      type="checkbox" 
                      checked={rememberMe} 
                      onChange={(e) => setRememberMe(e.target.checked)} 
                    />
                    <span>Remember Me</span>
                  </label>
                </div>
              </>
            )}

            <button
              type="submit"
              className={`login-submit-btn ${loading ? 'loading' : ''}`}
              disabled={loading}
            >
              {loading ? (
                <div className="spinner-small"></div>
              ) : (
                <>
                  <span>{isRegister ? 'Register' : 'Sign In'}</span>
                  <LogIn size={20} />
                </>
              )}
            </button>
          </form>

          <div className="login-switch-mode">
            <button className="btn-link" onClick={() => setIsRegister(!isRegister)}>
              {isRegister ? 'Already have an account? Sign In' : "Don't have an account? Create one"}
            </button>
          </div>

          <div style={{ marginTop: '20px', padding: '15px', backgroundColor: 'rgba(255,255,255,0.05)', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
              <Database size={16} className="text-muted" />
              <span style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-color)' }}>Supabase Database Connection</span>
            </div>
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '12px', wordBreak: 'break-all' }}>
              {supabaseUrl || 'Not configured'}
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button 
                type="button"
                className="btn btn-outline btn-sm" 
                style={{ flex: 1, fontSize: '12px' }}
                onClick={handleReconfigureCloud}
              >
                Reconfigure Cloud
              </button>
            </div>
          </div>

          <div className="login-footer-modern">
            <div className="footer-line"></div>
            <p>© 2026 KA Design Accessories LTD <span className="app-version" style={{ opacity: 0.5, marginLeft: '8px' }}>v{version}</span></p>
            <div className="system-status">
              <div className="status-dot"></div>
              <span>System Secure</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
