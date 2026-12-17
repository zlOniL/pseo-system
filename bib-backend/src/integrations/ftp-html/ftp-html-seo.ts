import { Service } from '../../services/services.service';
import { applyCity } from '../../wordpress/seo-templates';

type ServiceSeo = Pick<Service, 'seo_title' | 'seo_description'>;

export function resolveFtpSeo(
  service: ServiceSeo | null,
  mainKeyword: string,
  metaDescription?: string | null,
  city?: string | null,
) {
  return {
    title: service?.seo_title?.trim()
      ? applyCity(service.seo_title.trim(), city ?? '')
      : mainKeyword,
    description: service?.seo_description?.trim()
      ? applyCity(service.seo_description.trim(), city ?? '')
      : metaDescription,
  };
}
