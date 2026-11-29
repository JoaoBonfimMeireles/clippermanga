import { YoutubePanel } from '@/components/youtube-panel';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <YoutubePanel id={(await params).id} />;
}
