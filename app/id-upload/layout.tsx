import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Guest ID for Hotel Check-in | Deepika & Harsh',
  description: 'Share your photo ID for a smooth hotel check-in.',
  robots: { index: false, follow: false },
};

export default function IdUploadLayout({ children }: { children: React.ReactNode }) {
  return children;
}
