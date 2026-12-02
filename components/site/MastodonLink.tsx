export default function MastodonLink({ url }: { url: string }) {
  return <link rel="me" href={url} />;
}
