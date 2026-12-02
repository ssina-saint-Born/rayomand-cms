import MyAccount from "@/components/shop/MyAccount";

export const dynamic = "force-dynamic";

export default function Page({ searchParams }: { searchParams: { ticket?: string } }) {
  return <MyAccount initialTicketId={Number(searchParams.ticket) || undefined} />;
}