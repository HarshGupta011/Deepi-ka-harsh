'use client';

import { useEffect, useState } from 'react';
import { CheckCircle, AlertCircle, Upload, Plus, X, Loader2, Lock } from 'lucide-react';
import { ID_SCRIPT_URL, prepareFile, uploadId } from '@/lib/idUpload';

interface Person {
  id: string;
  firstName: string;
  lastName: string;
  file: File | null;
  status: 'idle' | 'uploading' | 'done' | 'error';
  error?: string;
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function newPerson(): Person {
  return { id: newId(), firstName: '', lastName: '', file: null, status: 'idle' };
}

// Tolerates a pasted country code or leading zero.
function toLocalNumber(value: string, countryCode: string) {
  let digits = value.replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith(countryCode)) digits = digits.slice(countryCode.length);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

export default function IdUploadPage() {
  const [uploadKey, setUploadKey] = useState<string | null>(null);
  const [countryCode, setCountryCode] = useState('91');
  const [phone, setPhone] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  // Both are client-only: random ids and the key in the link would break prerendering.
  useEffect(() => {
    setUploadKey(new URLSearchParams(window.location.search).get('k') || '');
    setPeople([newPerson()]);
  }, []);

  const update = (id: string, patch: Partial<Person>) =>
    setPeople((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const pending = people.filter((p) => p.status !== 'done');
  const savedCount = people.length - pending.length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const localNumber = toLocalNumber(phone, countryCode);
    if (localNumber.length !== 10) {
      setFormError('Please enter your 10-digit mobile number.');
      return;
    }
    if (pending.some((p) => !p.firstName.trim() || !p.lastName.trim() || !p.file)) {
      setFormError('Please add a first name, last name and ID photo for each person.');
      return;
    }
    setFormError('');
    setBusy(true);
    for (const person of pending) {
      update(person.id, { status: 'uploading', error: undefined });
      try {
        const prepared = await prepareFile(person.file as File);
        await uploadId({
          key: uploadKey as string,
          id: person.id,
          firstName: person.firstName.trim(),
          lastName: person.lastName.trim(),
          phone: `+${countryCode}${localNumber}`,
          ...prepared,
        });
        update(person.id, { status: 'done' });
      } catch (err) {
        update(person.id, {
          status: 'error',
          error: err instanceof Error ? err.message : 'Upload failed. Please try again.',
        });
      }
    }
    setBusy(false);
  };

  const unavailable = !ID_SCRIPT_URL
    ? 'ID uploads are not open yet. Please check back soon.'
    : uploadKey === ''
      ? 'This link is incomplete. Please open the link from our WhatsApp message.'
      : '';

  return (
    <div style={{ background: '#E8F0E2' }}>
      <section className="-mt-16 md:-mt-20 pt-28 md:pt-36 pb-8 px-4 text-center">
        <h1 className="font-serif text-3xl sm:text-5xl mb-3" style={{ color: '#3D3D3D' }}>
          Hotel Check-in ID
        </h1>
        <p className="max-w-xl mx-auto text-sm sm:text-base" style={{ color: '#5A5A5A' }}>
          Share a government photo ID for each guest so your room is ready when you arrive.
        </p>
      </section>

      <section className="px-4 pb-16 md:pb-24">
        <div
          className="max-w-xl mx-auto rounded-2xl bg-white p-4 sm:p-8"
          style={{ border: '1px solid var(--soft-beige)', boxShadow: '0 4px 20px rgba(0,0,0,0.05)' }}
        >
          {unavailable ? (
            <p className="text-center py-6" style={{ color: '#3D3D3D' }}>{unavailable}</p>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-6">
              <div className="text-sm space-y-2" style={{ color: '#5A5A5A' }}>
                <p>
                  <strong>What to upload:</strong> the front of your Aadhaar card, or the photo page
                  of your passport. One photo or PDF per person.
                </p>
                <p className="flex gap-2">
                  <Lock className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  Saved privately for Deepika &amp; Harsh and used only for hotel check-in. We delete
                  our copy as soon as check-in is complete.
                </p>
                <p className="rounded-lg p-3" style={{ background: '#F6F2EA' }}>
                  <strong>Prefer not to share it online?</strong> That&apos;s completely fine. Just
                  show your Aadhaar or passport at the hotel reception when you arrive. Check-in may
                  take a little longer if the desk is busy.
                </p>
              </div>

              <div>
                <label htmlFor="phone" className="block mb-2 text-sm font-medium">Your mobile number</label>
                <div className="flex gap-2">
                  <select
                    aria-label="Country code"
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                    disabled={busy}
                    className="input-elegant text-base flex-shrink-0"
                  >
                    <option value="91">🇮🇳 +91</option>
                    <option value="1">🇺🇸 +1</option>
                  </select>
                  <input
                    id="phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel-national"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    disabled={busy}
                    className="input-elegant w-full min-w-0 text-base"
                    placeholder="10-digit number"
                  />
                </div>
              </div>

              {people.map((person, index) => (
                <fieldset
                  key={person.id}
                  disabled={busy || person.status === 'done'}
                  className="rounded-xl p-4 space-y-3"
                  style={{ border: '1px solid var(--soft-beige)' }}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">Guest {index + 1}</span>
                    {people.length > 1 && person.status !== 'done' && (
                      <button
                        type="button"
                        aria-label={`Remove guest ${index + 1}`}
                        onClick={() => setPeople((list) => list.filter((p) => p.id !== person.id))}
                        className="w-12 h-12 -m-3 flex items-center justify-center"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {person.status === 'done' ? (
                    <p className="flex items-center gap-2" style={{ color: '#4F7A45' }}>
                      <CheckCircle className="w-5 h-5 flex-shrink-0" />
                      Received for {person.firstName} {person.lastName}
                    </p>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <input
                          type="text"
                          aria-label="First name"
                          placeholder="First name"
                          value={person.firstName}
                          onChange={(e) => update(person.id, { firstName: e.target.value })}
                          className="input-elegant w-full text-base"
                        />
                        <input
                          type="text"
                          aria-label="Last name"
                          placeholder="Last name"
                          value={person.lastName}
                          onChange={(e) => update(person.id, { lastName: e.target.value })}
                          className="input-elegant w-full text-base"
                        />
                      </div>
                      <label
                        className="flex items-center justify-center gap-2 min-h-[56px] px-4 py-3 rounded-lg cursor-pointer text-sm text-center break-all"
                        style={{ border: '2px dashed #7BA3B5', color: '#3D3D3D' }}
                      >
                        <Upload className="w-5 h-5 flex-shrink-0" />
                        {person.file ? person.file.name : 'Choose or take a photo of the ID'}
                        <input
                          type="file"
                          accept="image/*,application/pdf"
                          className="sr-only"
                          onChange={(e) =>
                            update(person.id, { file: e.target.files?.[0] || null, status: 'idle', error: undefined })
                          }
                        />
                      </label>
                    </>
                  )}

                  {person.status === 'uploading' && (
                    <p className="flex items-center gap-2 text-sm">
                      <Loader2 className="w-4 h-4 animate-spin" /> Uploading, please keep this page open
                    </p>
                  )}
                  {person.status === 'error' && (
                    <p role="alert" className="flex gap-2 text-sm" style={{ color: '#A4453B' }}>
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" /> {person.error}
                    </p>
                  )}
                </fieldset>
              ))}

              <button
                type="button"
                disabled={busy}
                onClick={() => setPeople((list) => [...list, newPerson()])}
                className="w-full min-h-[48px] flex items-center justify-center gap-2 rounded-lg text-sm disabled:opacity-50"
                style={{ border: '1px solid #7BA3B5', color: '#3D3D3D' }}
              >
                <Plus className="w-4 h-4" /> Add family or room-mate
              </button>

              {formError && (
                <p role="alert" className="text-sm" style={{ color: '#A4453B' }}>{formError}</p>
              )}

              {pending.length > 0 ? (
                <button
                  type="submit"
                  disabled={busy || uploadKey === null}
                  className="btn-dusty-blue w-full min-h-[52px] rounded-lg font-medium disabled:opacity-60"
                >
                  {busy ? 'Uploading…' : 'Submit'}
                </button>
              ) : (
                savedCount > 0 && (
                  <p role="status" className="text-center font-medium" style={{ color: '#4F7A45' }}>
                    All done, thank you! See you at the wedding.
                  </p>
                )
              )}
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
