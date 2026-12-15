import { Injectable, OnModuleInit } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

@Injectable()
export class SupabaseService implements OnModuleInit {
  private client!: SupabaseClient;

  onModuleInit(): void {
    const selfHosted = process.env.SUPABASE_USE_SELF_HOSTED === 'true';
    const url = selfHosted ? process.env.SUPABASE_SELF_HOSTED_URL : process.env.SUPABASE_URL;
    const key = selfHosted ? process.env.SUPABASE_SELF_HOSTED_SERVICE_ROLE_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) {
      throw new Error(`Missing Supabase connection configuration for ${selfHosted ? 'self-hosted' : 'cloud'} mode.`);
    }
    this.client = createClient(
      url,
      key,
    ) as SupabaseClient;
  }

  getClient(): SupabaseClient {
    return this.client;
  }
}
