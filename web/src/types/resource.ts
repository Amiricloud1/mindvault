export interface CatalogResource {
  id: string;
  title: string;
  description?: string | null;
  price: string;
  resourceType: string;
  tags?: string[];
  publisherName?: string;
  walletAddress: string;
  verificationStatus: string;
  onchainStatus: string;
  onchainTxHash?: string;
  listed: boolean;
  accessUrl: string;
}
