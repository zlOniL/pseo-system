import { Service } from '../../services/services.service';
import { applyCity } from '../../wordpress/seo-templates';

type ServiceSeo = Pick<Service, 'seo_title' | 'seo_description'>;

export function resolveFtpSeo(
  service: ServiceSeo | null,
  mainKeyword: string,
  metaDescription?: string | null,
  city?: string | null,
) {
  const locality = city?.trim() ?? '';
  const resolveText = (text?: string | null) => {
    const value = text?.trim() ?? '';
    if (locality) return applyCity(value, locality);

    // Lisboa is the base-city placeholder used by the service SEO templates.
    // Main service pages have no city, so remove the location phrase as well.
    return value
      .replace(/\b(?:(?:em|na|no|de|da|do)\s+)?Lisboa\b/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/^[\s|,;:\u2013\u2014-]+|[\s|,;:\u2013\u2014-]+$/g, '');
  };

  return {
    title: resolveText(service?.seo_title) || mainKeyword,
    description: resolveText(service?.seo_description) || metaDescription,
  };
}
