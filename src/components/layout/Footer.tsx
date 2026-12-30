import { Link } from "react-router-dom";
import { Instagram, Facebook } from "lucide-react";
import { useBusinessSettings } from "@/hooks/use-business";
import { useCategories } from "@/hooks/use-categories";
import logo from "@/assets/logo-transparent.png";
import logoWebp from "@/assets/logo-transparent.webp";

// Only full http(s) URLs become links. A bare handle like "@name" or an empty
// string would render a broken link, so those are skipped.
function socialUrl(value: string | undefined): string | null {
  return value && /^https?:\/\//i.test(value) ? value : null;
}

export function Footer() {
  const { data: business } = useBusinessSettings();
  const { data: categories } = useCategories();
  const socialLinks = [
    {
      href: socialUrl(business?.social_links?.instagram),
      label: "imPRESSive Juice Bar on Instagram",
      Icon: Instagram,
    },
    {
      href: socialUrl(business?.social_links?.facebook),
      label: "imPRESSive Juice Bar on Facebook",
      Icon: Facebook,
    },
  ].filter((link) => link.href);

  return (
    <footer className="bg-brand-brown text-white py-16">
      <div className="container">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-12">
          {/* Brand */}
          <div className="lg:col-span-1">
            <Link to="/" className="flex items-center mb-4">
              <picture>
                <source srcSet={logoWebp} type="image/webp" />
                <img
                  src={logo}
                  alt="imPRESSive Juice Bar"
                  width={400}
                  height={348}
                  loading="lazy"
                  decoding="async"
                  className="h-24 w-auto object-contain mix-blend-multiply"
                />
              </picture>
            </Link>
            <p className="font-script text-lg text-brand-mustard mb-4">
              Cold-Pressed Happiness
            </p>
            <p className="text-white/70 text-[15px] mb-6">
              {business?.description ||
                "100% cold pressed juice. No added sugar. No dilution. No Preservatives."}
            </p>
            {/* Social */}
            {socialLinks.length > 0 && (
              <div className="flex gap-3">
                {socialLinks.map(({ href, label, Icon }) => (
                  <a
                    key={label}
                    href={href ?? undefined}
                    target="_blank"
                    rel="noopener me"
                    aria-label={label}
                    className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center transition-all hover:bg-brand-berry hover:-translate-y-1"
                  >
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </a>
                ))}
              </div>
            )}
          </div>

          {/* Menu Links */}
          <div>
            <h4 className="text-sm font-semibold uppercase tracking-widest mb-6">
              Menu
            </h4>
            <ul className="space-y-3">
              <li>
                <Link
                  to="/products"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  All Products
                </Link>
              </li>
              {categories?.map((category) => (
                <li key={category.id}>
                  <Link
                    to={`/products?category=${category.slug}`}
                    className="text-white/70 hover:text-brand-berry transition-colors"
                  >
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Company Links */}
          <div>
            <h4 className="text-sm font-semibold uppercase tracking-widest mb-6">
              Company
            </h4>
            <ul className="space-y-3">
              <li>
                <Link
                  to="/about"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  Our Story
                </Link>
              </li>
              <li>
                <Link
                  to="/contact"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  Contact Us
                </Link>
              </li>
              <li>
                <a
                  href="/#locations"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  Locations
                </a>
              </li>
            </ul>
          </div>

          {/* Support Links */}
          <div>
            <h4 className="text-sm font-semibold uppercase tracking-widest mb-6">
              Support
            </h4>
            <ul className="space-y-3">
              <li>
                <Link
                  to="/account"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  My Account
                </Link>
              </li>
              <li>
                <Link
                  to="/gift-cards/balance"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  Check Gift Card Balance
                </Link>
              </li>
              <li>
                <Link
                  to="/contact"
                  className="text-white/70 hover:text-brand-berry transition-colors"
                >
                  Contact
                </Link>
              </li>
            </ul>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="mt-16 pt-8 border-t border-white/10 flex flex-wrap justify-between gap-4 text-sm text-white/50">
          <p>
            © {new Date().getFullYear()}{" "}
            {business?.business_name || "imPRESSive Juice Bar"}. All rights
            reserved.
          </p>
          <div className="flex flex-wrap gap-6">
            <a href="/privacy-policy" className="hover:text-white transition-colors">
              Privacy Policy
            </a>
            <a href="/terms" className="hover:text-white transition-colors">
              Terms of Service
            </a>
            <a href="/accessibility" className="hover:text-white transition-colors">
              Accessibility
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
