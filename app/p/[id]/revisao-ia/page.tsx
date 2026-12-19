import { RevisaoIA } from '@/components/revisao-ia';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <RevisaoIA id={(await params).id} />;
}
