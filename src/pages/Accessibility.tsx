import { Layout } from "@/components/layout/Layout";
import { PageSeo } from "@/components/PageSeo";
import { LegalContent } from "@/components/LegalContent";
import { ACCESSIBILITY_PAGE, PAGE_SEO } from "@/config/page-content";

export default function Accessibility() {
  return (
    <Layout>
      <PageSeo
        title={PAGE_SEO.accessibility.title}
        description={PAGE_SEO.accessibility.description}
      />
      <LegalContent page={ACCESSIBILITY_PAGE} />
    </Layout>
  );
}
