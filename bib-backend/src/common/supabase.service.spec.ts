import { SupabaseService } from './supabase.service';
import { createClient } from '@supabase/supabase-js';
jest.mock('@supabase/supabase-js', () => ({ createClient: jest.fn(() => ({})) }));
describe('Supabase connection selection', () => {
 const original = { ...process.env };
 beforeEach(() => { process.env = { ...original, SUPABASE_URL: 'https://cloud.example.com', SUPABASE_SERVICE_ROLE_KEY: 'cloud-key', SUPABASE_SELF_HOSTED_URL: 'https://temporary.example.com', SUPABASE_SELF_HOSTED_SERVICE_ROLE_KEY: 'temporary-key' }; delete process.env.SUPABASE_USE_SELF_HOSTED; jest.clearAllMocks(); });
 afterAll(() => { process.env = original; });
 it('uses the original cloud connection by default', () => { new SupabaseService().onModuleInit(); expect(createClient).toHaveBeenCalledWith('https://cloud.example.com', 'cloud-key'); });
 it('uses only temporary credentials when explicitly enabled', () => { process.env.SUPABASE_USE_SELF_HOSTED = 'true'; new SupabaseService().onModuleInit(); expect(createClient).toHaveBeenCalledWith('https://temporary.example.com', 'temporary-key'); });
 it('fails rather than mixing cloud and temporary credentials', () => { process.env.SUPABASE_USE_SELF_HOSTED = 'true'; delete process.env.SUPABASE_SELF_HOSTED_SERVICE_ROLE_KEY; expect(() => new SupabaseService().onModuleInit()).toThrow('self-hosted'); expect(createClient).not.toHaveBeenCalled(); });
});
