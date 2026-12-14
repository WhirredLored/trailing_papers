export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      app_user: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          full_name: string | null
          id: string
          role: Database["public"]["Enums"]["user_role"]
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          full_name?: string | null
          id: string
          role: Database["public"]["Enums"]["user_role"]
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          full_name?: string | null
          id?: string
          role?: Database["public"]["Enums"]["user_role"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_user_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      assembly: {
        Row: {
          active: boolean
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          driver_unit: Database["public"]["Enums"]["assembly_driver_unit"]
          id: string
          name: string
          notes: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          driver_unit?: Database["public"]["Enums"]["assembly_driver_unit"]
          id?: string
          name: string
          notes?: string | null
          updated_at?: string
        }
        Update: {
          active?: boolean
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          driver_unit?: Database["public"]["Enums"]["assembly_driver_unit"]
          id?: string
          name?: string
          notes?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "assembly_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      assembly_component: {
        Row: {
          assembly_id: string
          catalog_item_id: string
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          notes: string | null
          package_size: number
          quantity_per_driver: number
          rounding_rule: Database["public"]["Enums"]["rounding_rule"]
          sort_order: number
          updated_at: string
          waste_percent_bp: number
        }
        ComputedFields: never
        Insert: {
          assembly_id: string
          catalog_item_id: string
          company_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          package_size?: number
          quantity_per_driver: number
          rounding_rule?: Database["public"]["Enums"]["rounding_rule"]
          sort_order?: number
          updated_at?: string
          waste_percent_bp?: number
        }
        Update: {
          assembly_id?: string
          catalog_item_id?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          notes?: string | null
          package_size?: number
          quantity_per_driver?: number
          rounding_rule?: Database["public"]["Enums"]["rounding_rule"]
          sort_order?: number
          updated_at?: string
          waste_percent_bp?: number
        }
        Relationships: [
          {
            foreignKeyName: "assembly_component_assembly_id_fkey"
            columns: ["assembly_id"]
            isOneToOne: false
            referencedRelation: "assembly"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assembly_component_catalog_item_id_fkey"
            columns: ["catalog_item_id"]
            isOneToOne: false
            referencedRelation: "catalog_item"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "assembly_component_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      audit_event: {
        Row: {
          action: string
          actor_label: string | null
          actor_user_id: string | null
          company_id: string
          detail: NonNullable<Json>
          entity_id: string
          entity_type: string
          id: string
          ip: unknown
          occurred_at: string
          share_link_id: string | null
          user_agent: string | null
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_label?: string | null
          actor_user_id?: string | null
          company_id: string
          detail?: NonNullable<Json>
          entity_id: string
          entity_type: string
          id?: string
          ip?: unknown
          occurred_at?: string
          share_link_id?: string | null
          user_agent?: string | null
        }
        Update: {
          action?: string
          actor_label?: string | null
          actor_user_id?: string | null
          company_id?: string
          detail?: NonNullable<Json>
          entity_id?: string
          entity_type?: string
          id?: string
          ip?: unknown
          occurred_at?: string
          share_link_id?: string | null
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_event_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_event_share_link_id_fkey"
            columns: ["share_link_id"]
            isOneToOne: false
            referencedRelation: "share_link"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_item: {
        Row: {
          active: boolean
          code: string
          company_id: string
          created_at: string
          created_by: string | null
          default_markup_bp: number
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          id: string
          kind: Database["public"]["Enums"]["catalog_item_kind"]
          name: string
          notes: string | null
          taxable: boolean
          unit: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          code: string
          company_id: string
          created_at?: string
          created_by?: string | null
          default_markup_bp?: number
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["catalog_item_kind"]
          name: string
          notes?: string | null
          taxable?: boolean
          unit?: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents?: number
          updated_at?: string
        }
        Update: {
          active?: boolean
          code?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          default_markup_bp?: number
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["catalog_item_kind"]
          name?: string
          notes?: string | null
          taxable?: boolean
          unit?: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "catalog_item_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      catalog_item_price_history: {
        Row: {
          catalog_item_id: string
          changed_at: string
          changed_by: string | null
          company_id: string
          id: string
          new_price_cents: number
          old_price_cents: number
        }
        ComputedFields: never
        Insert: {
          catalog_item_id: string
          changed_at?: string
          changed_by?: string | null
          company_id: string
          id?: string
          new_price_cents: number
          old_price_cents: number
        }
        Update: {
          catalog_item_id?: string
          changed_at?: string
          changed_by?: string | null
          company_id?: string
          id?: string
          new_price_cents?: number
          old_price_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "catalog_item_price_history_catalog_item_id_fkey"
            columns: ["catalog_item_id"]
            isOneToOne: false
            referencedRelation: "catalog_item"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "catalog_item_price_history_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      change_order: {
        Row: {
          capture_photo_path: string | null
          captured_offline: boolean
          captured_via: string
          client_capture_id: string | null
          client_signature_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          declined_at: string | null
          description: string | null
          estimate_id: string
          id: string
          issued_at: string | null
          new_contract_cents: number | null
          number: number
          original_contract_cents: number | null
          pdf_document_id: string | null
          prior_changes_cents: number | null
          project_id: string
          reason: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days: number
          status: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents: number
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        ComputedFields: never
        Insert: {
          capture_photo_path?: string | null
          captured_offline?: boolean
          captured_via?: string
          client_capture_id?: string | null
          client_signature_id?: string | null
          company_id: string
          created_at?: string
          created_by?: string | null
          declined_at?: string | null
          description?: string | null
          estimate_id: string
          id?: string
          issued_at?: string | null
          new_contract_cents?: number | null
          number: number
          original_contract_cents?: number | null
          pdf_document_id?: string | null
          prior_changes_cents?: number | null
          project_id: string
          reason?: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days?: number
          status?: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents?: number
          tax_cents?: number
          tax_rate_bp?: number
          taxable_subtotal_cents?: number
          title: string
          total_cents?: number
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
        }
        Update: {
          capture_photo_path?: string | null
          captured_offline?: boolean
          captured_via?: string
          client_capture_id?: string | null
          client_signature_id?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          declined_at?: string | null
          description?: string | null
          estimate_id?: string
          id?: string
          issued_at?: string | null
          new_contract_cents?: number | null
          number?: number
          original_contract_cents?: number | null
          pdf_document_id?: string | null
          prior_changes_cents?: number | null
          project_id?: string
          reason?: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days?: number
          status?: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents?: number
          tax_cents?: number
          tax_rate_bp?: number
          taxable_subtotal_cents?: number
          title?: string
          total_cents?: number
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "change_order_client_signature_id_fkey"
            columns: ["client_signature_id"]
            isOneToOne: false
            referencedRelation: "signature"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_order_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_order_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "estimate"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_order_pdf_document_id_fkey"
            columns: ["pdf_document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_order_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
      change_order_line: {
        Row: {
          catalog_item_id: string | null
          change_order_id: string
          company_id: string
          created_at: string
          created_by: string | null
          description: string
          group_label: string | null
          id: string
          kind: Database["public"]["Enums"]["catalog_item_kind"]
          quantity: number
          sort_order: number
          taxable: boolean
          unit: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents: number
          unit_price_cents: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          catalog_item_id?: string | null
          change_order_id: string
          company_id: string
          created_at?: string
          created_by?: string | null
          description: string
          group_label?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["catalog_item_kind"]
          quantity?: number
          sort_order?: number
          taxable?: boolean
          unit?: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents?: number
          unit_price_cents?: number
          updated_at?: string
        }
        Update: {
          catalog_item_id?: string | null
          change_order_id?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          description?: string
          group_label?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["catalog_item_kind"]
          quantity?: number
          sort_order?: number
          taxable?: boolean
          unit?: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents?: number
          unit_price_cents?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "change_order_line_catalog_item_id_fkey"
            columns: ["catalog_item_id"]
            isOneToOne: false
            referencedRelation: "catalog_item"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_order_line_change_order_id_fkey"
            columns: ["change_order_id"]
            isOneToOne: false
            referencedRelation: "change_order"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "change_order_line_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      client: {
        Row: {
          billing_address: string | null
          company_id: string
          company_name: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          emails: string[]
          id: string
          name: string
          notes: string | null
          phones: string[]
          referral_source: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          billing_address?: string | null
          company_id: string
          company_name?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          emails?: string[]
          id?: string
          name: string
          notes?: string | null
          phones?: string[]
          referral_source?: string | null
          updated_at?: string
        }
        Update: {
          billing_address?: string | null
          company_id?: string
          company_name?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          emails?: string[]
          id?: string
          name?: string
          notes?: string | null
          phones?: string[]
          referral_source?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "client_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      company: {
        Row: {
          address_line1: string | null
          address_line2: string | null
          city: string | null
          created_at: string
          currency: string
          dba: string | null
          default_tax_bp: number
          deleted_at: string | null
          deleted_by: string | null
          deposit_fixed_cents: number | null
          deposit_pct: number | null
          email: string | null
          id: string
          insurance_carrier: string | null
          insurance_expires_at: string | null
          insurance_policy: string | null
          legal_name: string | null
          license_expires_at: string | null
          license_number: string | null
          logo_path: string | null
          name: string
          payment_terms_days: number
          phone: string | null
          state: string | null
          tax_id: string | null
          updated_at: string
          website: string | null
          zip: string | null
        }
        ComputedFields: never
        Insert: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          created_at?: string
          currency?: string
          dba?: string | null
          default_tax_bp?: number
          deleted_at?: string | null
          deleted_by?: string | null
          deposit_fixed_cents?: number | null
          deposit_pct?: number | null
          email?: string | null
          id?: string
          insurance_carrier?: string | null
          insurance_expires_at?: string | null
          insurance_policy?: string | null
          legal_name?: string | null
          license_expires_at?: string | null
          license_number?: string | null
          logo_path?: string | null
          name: string
          payment_terms_days?: number
          phone?: string | null
          state?: string | null
          tax_id?: string | null
          updated_at?: string
          website?: string | null
          zip?: string | null
        }
        Update: {
          address_line1?: string | null
          address_line2?: string | null
          city?: string | null
          created_at?: string
          currency?: string
          dba?: string | null
          default_tax_bp?: number
          deleted_at?: string | null
          deleted_by?: string | null
          deposit_fixed_cents?: number | null
          deposit_pct?: number | null
          email?: string | null
          id?: string
          insurance_carrier?: string | null
          insurance_expires_at?: string | null
          insurance_policy?: string | null
          legal_name?: string | null
          license_expires_at?: string | null
          license_number?: string | null
          logo_path?: string | null
          name?: string
          payment_terms_days?: number
          phone?: string | null
          state?: string | null
          tax_id?: string | null
          updated_at?: string
          website?: string | null
          zip?: string | null
        }
        Relationships: []
      }
      company_payment_account: {
        Row: {
          card_surcharge_bp: number
          card_surcharge_enabled: boolean
          charges_enabled: boolean
          company_id: string
          created_at: string
          details_submitted: boolean
          disabled_reason: string | null
          payouts_enabled: boolean
          status: string
          status_checked_at: string | null
          stripe_account_id: string | null
          surcharge_acknowledged_at: string | null
          surcharge_acknowledged_by: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          card_surcharge_bp?: number
          card_surcharge_enabled?: boolean
          charges_enabled?: boolean
          company_id: string
          created_at?: string
          details_submitted?: boolean
          disabled_reason?: string | null
          payouts_enabled?: boolean
          status?: string
          status_checked_at?: string | null
          stripe_account_id?: string | null
          surcharge_acknowledged_at?: string | null
          surcharge_acknowledged_by?: string | null
          updated_at?: string
        }
        Update: {
          card_surcharge_bp?: number
          card_surcharge_enabled?: boolean
          charges_enabled?: boolean
          company_id?: string
          created_at?: string
          details_submitted?: boolean
          disabled_reason?: string | null
          payouts_enabled?: boolean
          status?: string
          status_checked_at?: string | null
          stripe_account_id?: string | null
          surcharge_acknowledged_at?: string | null
          surcharge_acknowledged_by?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "company_payment_account_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: true
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      document: {
        Row: {
          byte_size: number
          company_id: string
          created_at: string
          generated_at: string
          generated_by: string | null
          id: string
          kind: Database["public"]["Enums"]["document_kind"]
          number: number
          number_text: string
          related_id: string
          sha256: string
          storage_path: string
          version: number
        }
        ComputedFields: never
        Insert: {
          byte_size: number
          company_id: string
          created_at?: string
          generated_at?: string
          generated_by?: string | null
          id?: string
          kind: Database["public"]["Enums"]["document_kind"]
          number: number
          number_text: string
          related_id: string
          sha256: string
          storage_path: string
          version: number
        }
        Update: {
          byte_size?: number
          company_id?: string
          created_at?: string
          generated_at?: string
          generated_by?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["document_kind"]
          number?: number
          number_text?: string
          related_id?: string
          sha256?: string
          storage_path?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "document_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      document_counter: {
        Row: {
          company_id: string
          created_at: string
          kind: Database["public"]["Enums"]["document_kind"]
          last_value: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          kind: Database["public"]["Enums"]["document_kind"]
          last_value?: number
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          kind?: Database["public"]["Enums"]["document_kind"]
          last_value?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "document_counter_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      estimate: {
        Row: {
          balance_due_cents: number
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          deposit_due_cents: number
          deposit_mode: Database["public"]["Enums"]["amount_mode"]
          deposit_value: number
          detail_level: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents: number
          discount_mode: Database["public"]["Enums"]["amount_mode"]
          discount_value: number
          estimated_cost_cents: number
          expires_at: string | null
          id: string
          internal_notes: string | null
          issued_at: string | null
          margin_bp: number
          margin_cents: number
          notes_to_client: string | null
          pdf_document_id: string | null
          pricing_bp: number
          pricing_mode: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id: string
          revised_from_estimate_id: string | null
          status: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents: number
          superseded_by_estimate_id: string | null
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          terms: string | null
          title: string | null
          total_cents: number
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          balance_due_cents?: number
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          deposit_due_cents?: number
          deposit_mode?: Database["public"]["Enums"]["amount_mode"]
          deposit_value?: number
          detail_level?: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents?: number
          discount_mode?: Database["public"]["Enums"]["amount_mode"]
          discount_value?: number
          estimated_cost_cents?: number
          expires_at?: string | null
          id?: string
          internal_notes?: string | null
          issued_at?: string | null
          margin_bp?: number
          margin_cents?: number
          notes_to_client?: string | null
          pdf_document_id?: string | null
          pricing_bp?: number
          pricing_mode?: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id: string
          revised_from_estimate_id?: string | null
          status?: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents?: number
          superseded_by_estimate_id?: string | null
          tax_cents?: number
          tax_rate_bp?: number
          taxable_subtotal_cents?: number
          terms?: string | null
          title?: string | null
          total_cents?: number
          updated_at?: string
          version?: number
        }
        Update: {
          balance_due_cents?: number
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          deposit_due_cents?: number
          deposit_mode?: Database["public"]["Enums"]["amount_mode"]
          deposit_value?: number
          detail_level?: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents?: number
          discount_mode?: Database["public"]["Enums"]["amount_mode"]
          discount_value?: number
          estimated_cost_cents?: number
          expires_at?: string | null
          id?: string
          internal_notes?: string | null
          issued_at?: string | null
          margin_bp?: number
          margin_cents?: number
          notes_to_client?: string | null
          pdf_document_id?: string | null
          pricing_bp?: number
          pricing_mode?: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id?: string
          revised_from_estimate_id?: string | null
          status?: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents?: number
          superseded_by_estimate_id?: string | null
          tax_cents?: number
          tax_rate_bp?: number
          taxable_subtotal_cents?: number
          terms?: string | null
          title?: string | null
          total_cents?: number
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "estimate_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_pdf_document_fkey"
            columns: ["pdf_document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_revised_from_estimate_id_fkey"
            columns: ["revised_from_estimate_id"]
            isOneToOne: false
            referencedRelation: "estimate"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_superseded_by_estimate_id_fkey"
            columns: ["superseded_by_estimate_id"]
            isOneToOne: false
            referencedRelation: "estimate"
            referencedColumns: ["id"]
          },
        ]
      }
      estimate_line: {
        Row: {
          assembly_group_id: string | null
          assembly_id: string | null
          catalog_item_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          derivation: string | null
          description: string
          driver_quantity: number | null
          estimate_id: string
          group_label: string | null
          id: string
          is_optional: boolean
          is_selected: boolean
          kind: Database["public"]["Enums"]["catalog_item_kind"]
          quantity: number
          sort_order: number
          taxable: boolean
          unit: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents: number
          unit_price_cents: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          assembly_group_id?: string | null
          assembly_id?: string | null
          catalog_item_id?: string | null
          company_id: string
          created_at?: string
          created_by?: string | null
          derivation?: string | null
          description: string
          driver_quantity?: number | null
          estimate_id: string
          group_label?: string | null
          id?: string
          is_optional?: boolean
          is_selected?: boolean
          kind?: Database["public"]["Enums"]["catalog_item_kind"]
          quantity?: number
          sort_order?: number
          taxable?: boolean
          unit?: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents?: number
          unit_price_cents?: number
          updated_at?: string
        }
        Update: {
          assembly_group_id?: string | null
          assembly_id?: string | null
          catalog_item_id?: string | null
          company_id?: string
          created_at?: string
          created_by?: string | null
          derivation?: string | null
          description?: string
          driver_quantity?: number | null
          estimate_id?: string
          group_label?: string | null
          id?: string
          is_optional?: boolean
          is_selected?: boolean
          kind?: Database["public"]["Enums"]["catalog_item_kind"]
          quantity?: number
          sort_order?: number
          taxable?: boolean
          unit?: Database["public"]["Enums"]["catalog_item_unit"]
          unit_cost_cents?: number
          unit_price_cents?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "estimate_line_assembly_id_fkey"
            columns: ["assembly_id"]
            isOneToOne: false
            referencedRelation: "assembly"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_line_catalog_item_id_fkey"
            columns: ["catalog_item_id"]
            isOneToOne: false
            referencedRelation: "catalog_item"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_line_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "estimate_line_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "estimate"
            referencedColumns: ["id"]
          },
        ]
      }
      evidence_packet: {
        Row: {
          as_of: string
          company_id: string
          created_at: string
          created_by: string | null
          document_id: string | null
          from_date: string | null
          id: string
          include_internal: boolean
          phase_id: string | null
          project_id: string
          scope: Database["public"]["Enums"]["packet_scope"]
          to_date: string | null
        }
        ComputedFields: never
        Insert: {
          as_of?: string
          company_id: string
          created_at?: string
          created_by?: string | null
          document_id?: string | null
          from_date?: string | null
          id?: string
          include_internal?: boolean
          phase_id?: string | null
          project_id: string
          scope?: Database["public"]["Enums"]["packet_scope"]
          to_date?: string | null
        }
        Update: {
          as_of?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          document_id?: string | null
          from_date?: string | null
          id?: string
          include_internal?: boolean
          phase_id?: string | null
          project_id?: string
          scope?: Database["public"]["Enums"]["packet_scope"]
          to_date?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "evidence_packet_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_packet_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_packet_phase_id_fkey"
            columns: ["phase_id"]
            isOneToOne: false
            referencedRelation: "phase"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "evidence_packet_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
      invite_token: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          email: string
          expires_at: string
          id: string
          role: Database["public"]["Enums"]["user_role"]
          token: string
          used_at: string | null
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          email: string
          expires_at?: string
          id?: string
          role: Database["public"]["Enums"]["user_role"]
          token?: string
          used_at?: string | null
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          email?: string
          expires_at?: string
          id?: string
          role?: Database["public"]["Enums"]["user_role"]
          token?: string
          used_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invite_token_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice: {
        Row: {
          amount_paid_cents: number
          balance_cents: number | null
          billed_before_cents: number | null
          company_id: string
          contract_total_cents: number | null
          created_at: string
          created_by: string | null
          credited_cents: number
          credits_invoice_id: string | null
          due_date: string | null
          estimate_id: string | null
          id: string
          issue_date: string | null
          issued_at: string | null
          kind: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at: string | null
          notes: string | null
          number: number | null
          number_text: string | null
          pdf_document_id: string | null
          project_id: string
          status: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents: number
          tax_portion_cents: number
          terms: string | null
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          write_off_reason: string | null
          written_off_at: string | null
          written_off_by: string | null
        }
        ComputedFields: never
        Insert: {
          amount_paid_cents?: number
          balance_cents?: never
          billed_before_cents?: number | null
          company_id: string
          contract_total_cents?: number | null
          created_at?: string
          created_by?: string | null
          credited_cents?: number
          credits_invoice_id?: string | null
          due_date?: string | null
          estimate_id?: string | null
          id?: string
          issue_date?: string | null
          issued_at?: string | null
          kind: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at?: string | null
          notes?: string | null
          number?: number | null
          number_text?: string | null
          pdf_document_id?: string | null
          project_id: string
          status?: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents?: number
          tax_portion_cents?: number
          terms?: string | null
          title: string
          total_cents?: number
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          write_off_reason?: string | null
          written_off_at?: string | null
          written_off_by?: string | null
        }
        Update: {
          amount_paid_cents?: number
          balance_cents?: never
          billed_before_cents?: number | null
          company_id?: string
          contract_total_cents?: number | null
          created_at?: string
          created_by?: string | null
          credited_cents?: number
          credits_invoice_id?: string | null
          due_date?: string | null
          estimate_id?: string | null
          id?: string
          issue_date?: string | null
          issued_at?: string | null
          kind?: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at?: string | null
          notes?: string | null
          number?: number | null
          number_text?: string | null
          pdf_document_id?: string | null
          project_id?: string
          status?: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents?: number
          tax_portion_cents?: number
          terms?: string | null
          title?: string
          total_cents?: number
          updated_at?: string
          void_reason?: string | null
          voided_at?: string | null
          voided_by?: string | null
          write_off_reason?: string | null
          written_off_at?: string | null
          written_off_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_credits_invoice_id_fkey"
            columns: ["credits_invoice_id"]
            isOneToOne: false
            referencedRelation: "invoice"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_estimate_id_fkey"
            columns: ["estimate_id"]
            isOneToOne: false
            referencedRelation: "estimate"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_pdf_document_id_fkey"
            columns: ["pdf_document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_line: {
        Row: {
          amount_cents: number
          company_id: string
          created_at: string
          description: string
          id: string
          invoice_id: string
          percent_complete: number | null
          sort_order: number
          source_key: string | null
          tax_portion_cents: number
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          company_id: string
          created_at?: string
          description: string
          id?: string
          invoice_id: string
          percent_complete?: number | null
          sort_order?: number
          source_key?: string | null
          tax_portion_cents?: number
        }
        Update: {
          amount_cents?: number
          company_id?: string
          created_at?: string
          description?: string
          id?: string
          invoice_id?: string
          percent_complete?: number | null
          sort_order?: number
          source_key?: string | null
          tax_portion_cents?: number
        }
        Relationships: [
          {
            foreignKeyName: "invoice_line_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_line_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoice"
            referencedColumns: ["id"]
          },
        ]
      }
      invoice_reminder: {
        Row: {
          channel: string
          company_id: string
          error: string | null
          id: string
          invoice_id: string
          message: string | null
          outcome: string
          provider_id: string | null
          recipients: string[]
          sent_at: string
          sent_by: string | null
        }
        ComputedFields: never
        Insert: {
          channel: string
          company_id: string
          error?: string | null
          id?: string
          invoice_id: string
          message?: string | null
          outcome: string
          provider_id?: string | null
          recipients?: string[]
          sent_at?: string
          sent_by?: string | null
        }
        Update: {
          channel?: string
          company_id?: string
          error?: string | null
          id?: string
          invoice_id?: string
          message?: string | null
          outcome?: string
          provider_id?: string | null
          recipients?: string[]
          sent_at?: string
          sent_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "invoice_reminder_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invoice_reminder_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoice"
            referencedColumns: ["id"]
          },
        ]
      }
      payment: {
        Row: {
          amount_cents: number
          company_id: string
          created_at: string
          failed_at: string | null
          failure_reason: string | null
          fee_cents: number | null
          id: string
          invoice_id: string
          method: Database["public"]["Enums"]["payment_method"]
          net_cents: number | null
          paid_at: string | null
          raw_event_id: string | null
          receipt_document_id: string | null
          received_on: string | null
          recorded_by: string | null
          reference: string | null
          refunded_cents: number
          source: string
          status: Database["public"]["Enums"]["payment_status"]
          stripe_balance_transaction_id: string | null
          stripe_charge_id: string | null
          stripe_checkout_session_id: string | null
          stripe_payment_intent_id: string | null
          surcharge_cents: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          company_id: string
          created_at?: string
          failed_at?: string | null
          failure_reason?: string | null
          fee_cents?: number | null
          id?: string
          invoice_id: string
          method: Database["public"]["Enums"]["payment_method"]
          net_cents?: number | null
          paid_at?: string | null
          raw_event_id?: string | null
          receipt_document_id?: string | null
          received_on?: string | null
          recorded_by?: string | null
          reference?: string | null
          refunded_cents?: number
          source: string
          status: Database["public"]["Enums"]["payment_status"]
          stripe_balance_transaction_id?: string | null
          stripe_charge_id?: string | null
          stripe_checkout_session_id?: string | null
          stripe_payment_intent_id?: string | null
          surcharge_cents?: number
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          company_id?: string
          created_at?: string
          failed_at?: string | null
          failure_reason?: string | null
          fee_cents?: number | null
          id?: string
          invoice_id?: string
          method?: Database["public"]["Enums"]["payment_method"]
          net_cents?: number | null
          paid_at?: string | null
          raw_event_id?: string | null
          receipt_document_id?: string | null
          received_on?: string | null
          recorded_by?: string | null
          reference?: string | null
          refunded_cents?: number
          source?: string
          status?: Database["public"]["Enums"]["payment_status"]
          stripe_balance_transaction_id?: string | null
          stripe_charge_id?: string | null
          stripe_checkout_session_id?: string | null
          stripe_payment_intent_id?: string | null
          surcharge_cents?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_invoice_id_fkey"
            columns: ["invoice_id"]
            isOneToOne: false
            referencedRelation: "invoice"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_receipt_document_id_fkey"
            columns: ["receipt_document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_refund: {
        Row: {
          amount_cents: number
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          payment_id: string
          reason: string
          status: string
          stripe_refund_id: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          amount_cents: number
          company_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          payment_id: string
          reason: string
          status: string
          stripe_refund_id?: string | null
          updated_at?: string
        }
        Update: {
          amount_cents?: number
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          payment_id?: string
          reason?: string
          status?: string
          stripe_refund_id?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "payment_refund_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payment_refund_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "payment"
            referencedColumns: ["id"]
          },
        ]
      }
      phase: {
        Row: {
          company_id: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          estimated_hours: number | null
          hours_from_estimate: boolean
          id: string
          name: string
          notes: string | null
          notes_changed_at: string | null
          project_id: string
          scheduled_date: string | null
          scheduled_end_date: string | null
          sort_order: number
          source_template_id: string | null
          status: Database["public"]["Enums"]["phase_status"]
          status_changed_at: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          estimated_hours?: number | null
          hours_from_estimate?: boolean
          id?: string
          name: string
          notes?: string | null
          notes_changed_at?: string | null
          project_id: string
          scheduled_date?: string | null
          scheduled_end_date?: string | null
          sort_order?: number
          source_template_id?: string | null
          status?: Database["public"]["Enums"]["phase_status"]
          status_changed_at?: string | null
          updated_at?: string
        }
        Update: {
          company_id?: string
          completed_at?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          estimated_hours?: number | null
          hours_from_estimate?: boolean
          id?: string
          name?: string
          notes?: string | null
          notes_changed_at?: string | null
          project_id?: string
          scheduled_date?: string | null
          scheduled_end_date?: string | null
          sort_order?: number
          source_template_id?: string | null
          status?: Database["public"]["Enums"]["phase_status"]
          status_changed_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "phase_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phase_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
      phase_assignee: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          phase_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          phase_id: string
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          phase_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "phase_assignee_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phase_assignee_phase_id_fkey"
            columns: ["phase_id"]
            isOneToOne: false
            referencedRelation: "phase"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phase_assignee_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "app_user"
            referencedColumns: ["id"]
          },
        ]
      }
      phase_estimate_line: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          estimate_line_id: string
          phase_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          estimate_line_id: string
          phase_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          estimate_line_id?: string
          phase_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "phase_estimate_line_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phase_estimate_line_estimate_line_id_fkey"
            columns: ["estimate_line_id"]
            isOneToOne: true
            referencedRelation: "estimate_line"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phase_estimate_line_phase_id_fkey"
            columns: ["phase_id"]
            isOneToOne: false
            referencedRelation: "phase"
            referencedColumns: ["id"]
          },
        ]
      }
      phase_template: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          id: string
          name: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          name: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "phase_template_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      phase_template_item: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          name: string
          sort_order: number
          template_id: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          name: string
          sort_order?: number
          template_id: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          name?: string
          sort_order?: number
          template_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "phase_template_item_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phase_template_item_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "phase_template"
            referencedColumns: ["id"]
          },
        ]
      }
      photo: {
        Row: {
          byte_size: number
          caption: string | null
          captured_at: string
          checklist_label: string | null
          client_upload_id: string
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          device_accuracy_m: number | null
          device_lat: number | null
          device_lon: number | null
          height: number | null
          id: string
          internal_only: boolean
          session_id: string
          sha256: string
          sort_order: number
          storage_path: string
          thumbnail_path: string
          updated_at: string
          uploaded_at: string
          width: number | null
        }
        ComputedFields: never
        Insert: {
          byte_size: number
          caption?: string | null
          captured_at: string
          checklist_label?: string | null
          client_upload_id: string
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          device_accuracy_m?: number | null
          device_lat?: number | null
          device_lon?: number | null
          height?: number | null
          id?: string
          internal_only?: boolean
          session_id: string
          sha256: string
          sort_order?: number
          storage_path: string
          thumbnail_path: string
          updated_at?: string
          uploaded_at?: string
          width?: number | null
        }
        Update: {
          byte_size?: number
          caption?: string | null
          captured_at?: string
          checklist_label?: string | null
          client_upload_id?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          device_accuracy_m?: number | null
          device_lat?: number | null
          device_lon?: number | null
          height?: number | null
          id?: string
          internal_only?: boolean
          session_id?: string
          sha256?: string
          sort_order?: number
          storage_path?: string
          thumbnail_path?: string
          updated_at?: string
          uploaded_at?: string
          width?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "photo_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_session_fk"
            columns: ["session_id", "company_id"]
            isOneToOne: false
            referencedRelation: "photo_session"
            referencedColumns: ["id", "company_id"]
          },
        ]
      }
      photo_checklist_item: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          id: string
          label: string
          phase_name: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          label: string
          phase_name: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          label?: string
          phase_name?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "photo_checklist_item_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      photo_session: {
        Row: {
          captured_offline: boolean
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          ended_at: string | null
          id: string
          kind: Database["public"]["Enums"]["photo_session_kind"]
          notes: string | null
          notes_changed_at: string | null
          phase_id: string
          project_id: string
          started_at: string
          updated_at: string
          weather_changed_at: string | null
          weather_note: string | null
        }
        ComputedFields: never
        Insert: {
          captured_offline?: boolean
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          ended_at?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["photo_session_kind"]
          notes?: string | null
          notes_changed_at?: string | null
          phase_id: string
          project_id: string
          started_at?: string
          updated_at?: string
          weather_changed_at?: string | null
          weather_note?: string | null
        }
        Update: {
          captured_offline?: boolean
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          ended_at?: string | null
          id?: string
          kind?: Database["public"]["Enums"]["photo_session_kind"]
          notes?: string | null
          notes_changed_at?: string | null
          phase_id?: string
          project_id?: string
          started_at?: string
          updated_at?: string
          weather_changed_at?: string | null
          weather_note?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "photo_session_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_session_phase_fk"
            columns: ["phase_id", "project_id", "company_id"]
            isOneToOne: false
            referencedRelation: "phase"
            referencedColumns: ["id", "project_id", "company_id"]
          },
          {
            foreignKeyName: "photo_session_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
      photo_set: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          id: string
          include_location: boolean
          project_id: string
          title: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          id?: string
          include_location?: boolean
          project_id: string
          title: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          id?: string
          include_location?: boolean
          project_id?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "photo_set_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_set_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
      photo_set_item: {
        Row: {
          company_id: string
          photo_id: string
          photo_set_id: string
          sort_order: number
        }
        ComputedFields: never
        Insert: {
          company_id: string
          photo_id: string
          photo_set_id: string
          sort_order?: number
        }
        Update: {
          company_id?: string
          photo_id?: string
          photo_set_id?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "photo_set_item_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_set_item_photo_id_fkey"
            columns: ["photo_id"]
            isOneToOne: false
            referencedRelation: "photo"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "photo_set_item_set_fk"
            columns: ["photo_set_id", "company_id"]
            isOneToOne: false
            referencedRelation: "photo_set"
            referencedColumns: ["id", "company_id"]
          },
        ]
      }
      processed_stripe_event: {
        Row: {
          company_id: string | null
          event_id: string
          outcome: string
          processed_at: string
          type: string
        }
        ComputedFields: never
        Insert: {
          company_id?: string | null
          event_id: string
          outcome: string
          processed_at?: string
          type: string
        }
        Update: {
          company_id?: string | null
          event_id?: string
          outcome?: string
          processed_at?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "processed_stripe_event_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      project: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          id: string
          property_id: string
          scope_summary: string | null
          start_date: string | null
          status: Database["public"]["Enums"]["project_status"]
          target_date: string | null
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          property_id: string
          scope_summary?: string | null
          start_date?: string | null
          status?: Database["public"]["Enums"]["project_status"]
          target_date?: string | null
          title: string
          updated_at?: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          property_id?: string
          scope_summary?: string | null
          start_date?: string | null
          status?: Database["public"]["Enums"]["project_status"]
          target_date?: string | null
          title?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_property_id_fkey"
            columns: ["property_id"]
            isOneToOne: false
            referencedRelation: "property"
            referencedColumns: ["id"]
          },
        ]
      }
      project_user: {
        Row: {
          assigned_at: string
          company_id: string
          project_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          assigned_at?: string
          company_id: string
          project_id: string
          user_id: string
        }
        Update: {
          assigned_at?: string
          company_id?: string
          project_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_user_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_user_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_user_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "app_user"
            referencedColumns: ["id"]
          },
        ]
      }
      property: {
        Row: {
          access_notes: string | null
          address_line1: string
          address_line2: string | null
          city: string | null
          client_id: string
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          id: string
          notes: string | null
          state: string | null
          unit_lot: string | null
          updated_at: string
          year_built: number | null
          zip: string | null
        }
        ComputedFields: never
        Insert: {
          access_notes?: string | null
          address_line1: string
          address_line2?: string | null
          city?: string | null
          client_id: string
          company_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          notes?: string | null
          state?: string | null
          unit_lot?: string | null
          updated_at?: string
          year_built?: number | null
          zip?: string | null
        }
        Update: {
          access_notes?: string | null
          address_line1?: string
          address_line2?: string | null
          city?: string | null
          client_id?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          id?: string
          notes?: string | null
          state?: string | null
          unit_lot?: string | null
          updated_at?: string
          year_built?: number | null
          zip?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "property_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "client"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "property_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      share_link: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          document_id: string | null
          expires_at: string
          id: string
          last_viewed_at: string | null
          photo_set_id: string | null
          revoked_at: string | null
          revoked_by: string | null
          token_hash: string
          view_count: number
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          document_id?: string | null
          expires_at?: string
          id?: string
          last_viewed_at?: string | null
          photo_set_id?: string | null
          revoked_at?: string | null
          revoked_by?: string | null
          token_hash: string
          view_count?: number
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          document_id?: string | null
          expires_at?: string
          id?: string
          last_viewed_at?: string | null
          photo_set_id?: string | null
          revoked_at?: string | null
          revoked_by?: string | null
          token_hash?: string
          view_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "share_link_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_link_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_link_photo_set_id_fkey"
            columns: ["photo_set_id"]
            isOneToOne: false
            referencedRelation: "photo_set"
            referencedColumns: ["id"]
          },
        ]
      }
      share_link_access: {
        Row: {
          company_id: string
          id: string
          ip: unknown
          referer: string | null
          share_link_id: string
          user_agent: string | null
          viewed_at: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          id?: string
          ip?: unknown
          referer?: string | null
          share_link_id: string
          user_agent?: string | null
          viewed_at?: string
        }
        Update: {
          company_id?: string
          id?: string
          ip?: unknown
          referer?: string | null
          share_link_id?: string
          user_agent?: string | null
          viewed_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "share_link_access_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "share_link_access_share_link_id_fkey"
            columns: ["share_link_id"]
            isOneToOne: false
            referencedRelation: "share_link"
            referencedColumns: ["id"]
          },
        ]
      }
      signature: {
        Row: {
          audit_json: NonNullable<Json>
          company_id: string
          consent_accepted_at: string
          consent_shown_version: string
          created_at: string
          document_id: string
          document_sha256: string
          id: string
          intent_statement_version: string
          ip: unknown
          method: Database["public"]["Enums"]["signature_method"]
          share_link_id: string | null
          signature_image_path: string | null
          signed_at: string
          signer_email: string
          signer_name: string
          signer_role: Database["public"]["Enums"]["signer_role"]
          signer_user_id: string | null
          typed_name: string | null
          user_agent: string | null
        }
        ComputedFields: never
        Insert: {
          audit_json?: NonNullable<Json>
          company_id: string
          consent_accepted_at: string
          consent_shown_version: string
          created_at?: string
          document_id: string
          document_sha256: string
          id?: string
          intent_statement_version: string
          ip?: unknown
          method: Database["public"]["Enums"]["signature_method"]
          share_link_id?: string | null
          signature_image_path?: string | null
          signed_at?: string
          signer_email: string
          signer_name: string
          signer_role: Database["public"]["Enums"]["signer_role"]
          signer_user_id?: string | null
          typed_name?: string | null
          user_agent?: string | null
        }
        Update: {
          audit_json?: NonNullable<Json>
          company_id?: string
          consent_accepted_at?: string
          consent_shown_version?: string
          created_at?: string
          document_id?: string
          document_sha256?: string
          id?: string
          intent_statement_version?: string
          ip?: unknown
          method?: Database["public"]["Enums"]["signature_method"]
          share_link_id?: string | null
          signature_image_path?: string | null
          signed_at?: string
          signer_email?: string
          signer_name?: string
          signer_role?: Database["public"]["Enums"]["signer_role"]
          signer_user_id?: string | null
          typed_name?: string | null
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "signature_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signature_document_id_fkey"
            columns: ["document_id"]
            isOneToOne: false
            referencedRelation: "document"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "signature_share_link_id_fkey"
            columns: ["share_link_id"]
            isOneToOne: false
            referencedRelation: "share_link"
            referencedColumns: ["id"]
          },
        ]
      }
      sync_receipt: {
        Row: {
          client_id: string
          company_id: string
          created_at: string
          created_by: string | null
          detail: NonNullable<Json>
          entity_id: string | null
          kind: string
          outcome: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          company_id: string
          created_at?: string
          created_by?: string | null
          detail?: NonNullable<Json>
          entity_id?: string | null
          kind: string
          outcome: string
        }
        Update: {
          client_id?: string
          company_id?: string
          created_at?: string
          created_by?: string | null
          detail?: NonNullable<Json>
          entity_id?: string | null
          kind?: string
          outcome?: string
        }
        Relationships: [
          {
            foreignKeyName: "sync_receipt_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
        ]
      }
      time_entry: {
        Row: {
          company_id: string
          created_at: string
          created_by: string | null
          created_offline: boolean
          deleted_at: string | null
          deleted_by: string | null
          duration_minutes: number | null
          ended_at: string | null
          id: string
          note: string | null
          phase_id: string
          project_id: string
          source: Database["public"]["Enums"]["time_entry_source"]
          started_at: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          company_id: string
          created_at?: string
          created_by?: string | null
          created_offline?: boolean
          deleted_at?: string | null
          deleted_by?: string | null
          duration_minutes?: never
          ended_at?: string | null
          id?: string
          note?: string | null
          phase_id: string
          project_id: string
          source: Database["public"]["Enums"]["time_entry_source"]
          started_at: string
          updated_at?: string
          user_id: string
        }
        Update: {
          company_id?: string
          created_at?: string
          created_by?: string | null
          created_offline?: boolean
          deleted_at?: string | null
          deleted_by?: string | null
          duration_minutes?: never
          ended_at?: string | null
          id?: string
          note?: string | null
          phase_id?: string
          project_id?: string
          source?: Database["public"]["Enums"]["time_entry_source"]
          started_at?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "time_entry_company_id_fkey"
            columns: ["company_id"]
            isOneToOne: false
            referencedRelation: "company"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "time_entry_phase_fk"
            columns: ["phase_id", "project_id", "company_id"]
            isOneToOne: false
            referencedRelation: "phase"
            referencedColumns: ["id", "project_id", "company_id"]
          },
          {
            foreignKeyName: "time_entry_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "project"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      allocate_document_number: {
        Args: {
          p_company_id: string
          p_kind: Database["public"]["Enums"]["document_kind"]
        }
        Returns: number
      }
      apply_field_write: {
        Args: {
          p_actor: string
          p_changed_at: string
          p_client_id: string
          p_company_id: string
          p_entity: string
          p_entity_id: string
          p_field: string
          p_value: string
        }
        Returns: Json
      }
      apply_phase_template: {
        Args: {
          p_actor: string
          p_company_id: string
          p_project_id: string
          p_template_id: string
        }
        Returns: {
          company_id: string
          completed_at: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          estimated_hours: number | null
          hours_from_estimate: boolean
          id: string
          name: string
          notes: string | null
          notes_changed_at: string | null
          project_id: string
          scheduled_date: string | null
          scheduled_end_date: string | null
          sort_order: number
          source_template_id: string | null
          status: Database["public"]["Enums"]["phase_status"]
          status_changed_at: string | null
          updated_at: string
        }[]
        SetofOptions: {
          from: "*"
          to: "phase"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      apply_stripe_payment_event: {
        Args: {
          p_amount_cents: number
          p_balance_txn_id: string
          p_charge_id: string
          p_company_id: string
          p_event_id: string
          p_event_type: string
          p_failure_reason: string
          p_fee_cents: number
          p_invoice_id: string
          p_method: Database["public"]["Enums"]["payment_method"]
          p_net_cents: number
          p_payment_intent_id: string
          p_refunds: Json
          p_session_id: string
          p_status: Database["public"]["Enums"]["payment_status"]
          p_surcharge_cents: number
        }
        Returns: string
      }
      auth_company_id: { Args: Record<PropertyKey, never>; Returns: string }
      auth_user_role: { Args: Record<PropertyKey, never>; Returns: string }
      close_change_order: {
        Args: {
          p_actor: string
          p_company_id: string
          p_id: string
          p_reason: string
          p_status: Database["public"]["Enums"]["change_order_status"]
        }
        Returns: {
          capture_photo_path: string | null
          captured_offline: boolean
          captured_via: string
          client_capture_id: string | null
          client_signature_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          declined_at: string | null
          description: string | null
          estimate_id: string
          id: string
          issued_at: string | null
          new_contract_cents: number | null
          number: number
          original_contract_cents: number | null
          pdf_document_id: string | null
          prior_changes_cents: number | null
          project_id: string
          reason: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days: number
          status: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents: number
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "change_order"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      close_invoice: {
        Args: {
          p_actor: string
          p_company_id: string
          p_id: string
          p_reason: string
          p_status: Database["public"]["Enums"]["invoice_status"]
        }
        Returns: {
          amount_paid_cents: number
          balance_cents: number | null
          billed_before_cents: number | null
          company_id: string
          contract_total_cents: number | null
          created_at: string
          created_by: string | null
          credited_cents: number
          credits_invoice_id: string | null
          due_date: string | null
          estimate_id: string | null
          id: string
          issue_date: string | null
          issued_at: string | null
          kind: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at: string | null
          notes: string | null
          number: number | null
          number_text: string | null
          pdf_document_id: string | null
          project_id: string
          status: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents: number
          tax_portion_cents: number
          terms: string | null
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          write_off_reason: string | null
          written_off_at: string | null
          written_off_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invoice"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_change_order: {
        Args: {
          p_actor: string
          p_captured_via: string
          p_company_id: string
          p_description: string
          p_photo_path: string
          p_project_id: string
          p_reason: Database["public"]["Enums"]["change_order_reason"]
          p_title: string
        }
        Returns: {
          capture_photo_path: string | null
          captured_offline: boolean
          captured_via: string
          client_capture_id: string | null
          client_signature_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          declined_at: string | null
          description: string | null
          estimate_id: string
          id: string
          issued_at: string | null
          new_contract_cents: number | null
          number: number
          original_contract_cents: number | null
          pdf_document_id: string | null
          prior_changes_cents: number | null
          project_id: string
          reason: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days: number
          status: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents: number
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "change_order"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_change_order_capture: {
        Args: {
          p_actor: string
          p_captured_offline: boolean
          p_client_capture_id: string
          p_company_id: string
          p_description: string
          p_photo_path: string
          p_project_id: string
          p_title: string
        }
        Returns: {
          capture_photo_path: string | null
          captured_offline: boolean
          captured_via: string
          client_capture_id: string | null
          client_signature_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          declined_at: string | null
          description: string | null
          estimate_id: string
          id: string
          issued_at: string | null
          new_contract_cents: number | null
          number: number
          original_contract_cents: number | null
          pdf_document_id: string | null
          prior_changes_cents: number | null
          project_id: string
          reason: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days: number
          status: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents: number
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "change_order"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_estimate_revision: {
        Args: { p_actor: string; p_company_id: string; p_estimate_id: string }
        Returns: {
          balance_due_cents: number
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          deposit_due_cents: number
          deposit_mode: Database["public"]["Enums"]["amount_mode"]
          deposit_value: number
          detail_level: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents: number
          discount_mode: Database["public"]["Enums"]["amount_mode"]
          discount_value: number
          estimated_cost_cents: number
          expires_at: string | null
          id: string
          internal_notes: string | null
          issued_at: string | null
          margin_bp: number
          margin_cents: number
          notes_to_client: string | null
          pdf_document_id: string | null
          pricing_bp: number
          pricing_mode: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id: string
          revised_from_estimate_id: string | null
          status: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents: number
          superseded_by_estimate_id: string | null
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          terms: string | null
          title: string | null
          total_cents: number
          updated_at: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "estimate"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_invoice_draft: {
        Args: {
          p_actor: string
          p_company_id: string
          p_credits_invoice_id: string
          p_estimate_id: string
          p_kind: Database["public"]["Enums"]["invoice_kind"]
          p_lines: Json
          p_notes: string
          p_project_id: string
          p_terms: string
          p_title: string
        }
        Returns: {
          amount_paid_cents: number
          balance_cents: number | null
          billed_before_cents: number | null
          company_id: string
          contract_total_cents: number | null
          created_at: string
          created_by: string | null
          credited_cents: number
          credits_invoice_id: string | null
          due_date: string | null
          estimate_id: string | null
          id: string
          issue_date: string | null
          issued_at: string | null
          kind: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at: string | null
          notes: string | null
          number: number | null
          number_text: string | null
          pdf_document_id: string | null
          project_id: string
          status: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents: number
          tax_portion_cents: number
          terms: string | null
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          write_off_reason: string | null
          written_off_at: string | null
          written_off_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invoice"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_photo_set: {
        Args: {
          p_actor: string
          p_allow_internal: string[]
          p_company_id: string
          p_expires_at: string
          p_include_location: boolean
          p_photo_ids: string[]
          p_project_id: string
          p_title: string
          p_token_hash: string
        }
        Returns: {
          company_id: string
          created_at: string
          created_by: string | null
          document_id: string | null
          expires_at: string
          id: string
          last_viewed_at: string | null
          photo_set_id: string | null
          revoked_at: string | null
          revoked_by: string | null
          token_hash: string
          view_count: number
        }
        SetofOptions: {
          from: "*"
          to: "share_link"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      document_number_text: {
        Args: {
          p_kind: Database["public"]["Enums"]["document_kind"]
          p_number: number
        }
        Returns: string
      }
      ensure_default_phase_template: {
        Args: { p_actor: string; p_company_id: string }
        Returns: string
      }
      ensure_default_photo_checklists: {
        Args: { p_actor: string; p_company_id: string }
        Returns: number
      }
      estimate_line_hours: {
        Args: {
          p_is_optional: boolean
          p_is_selected: boolean
          p_kind: Database["public"]["Enums"]["catalog_item_kind"]
          p_quantity: number
          p_unit: Database["public"]["Enums"]["catalog_item_unit"]
        }
        Returns: number
      }
      issue_change_order: {
        Args: {
          p_actor: string
          p_company_id: string
          p_id: string
          p_totals: Json
        }
        Returns: {
          capture_photo_path: string | null
          captured_offline: boolean
          captured_via: string
          client_capture_id: string | null
          client_signature_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          declined_at: string | null
          description: string | null
          estimate_id: string
          id: string
          issued_at: string | null
          new_contract_cents: number | null
          number: number
          original_contract_cents: number | null
          pdf_document_id: string | null
          prior_changes_cents: number | null
          project_id: string
          reason: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days: number
          status: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents: number
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "change_order"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      issue_estimate: {
        Args: {
          p_company_id: string
          p_detail_level: Database["public"]["Enums"]["estimate_detail_level"]
          p_estimate_id: string
          p_expires_at: string
          p_profit: Json
          p_totals: Json
        }
        Returns: {
          balance_due_cents: number
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          deposit_due_cents: number
          deposit_mode: Database["public"]["Enums"]["amount_mode"]
          deposit_value: number
          detail_level: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents: number
          discount_mode: Database["public"]["Enums"]["amount_mode"]
          discount_value: number
          estimated_cost_cents: number
          expires_at: string | null
          id: string
          internal_notes: string | null
          issued_at: string | null
          margin_bp: number
          margin_cents: number
          notes_to_client: string | null
          pdf_document_id: string | null
          pricing_bp: number
          pricing_mode: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id: string
          revised_from_estimate_id: string | null
          status: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents: number
          superseded_by_estimate_id: string | null
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          terms: string | null
          title: string | null
          total_cents: number
          updated_at: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "estimate"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      issue_invoice: {
        Args: {
          p_actor: string
          p_company_id: string
          p_due_date: string
          p_id: string
          p_issue_date: string
        }
        Returns: {
          amount_paid_cents: number
          balance_cents: number | null
          billed_before_cents: number | null
          company_id: string
          contract_total_cents: number | null
          created_at: string
          created_by: string | null
          credited_cents: number
          credits_invoice_id: string | null
          due_date: string | null
          estimate_id: string | null
          id: string
          issue_date: string | null
          issued_at: string | null
          kind: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at: string | null
          notes: string | null
          number: number | null
          number_text: string | null
          pdf_document_id: string | null
          project_id: string
          status: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents: number
          tax_portion_cents: number
          terms: string | null
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          write_off_reason: string | null
          written_off_at: string | null
          written_off_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invoice"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      project_base_estimate: {
        Args: { p_company_id: string; p_project_id: string }
        Returns: {
          balance_due_cents: number
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          deposit_due_cents: number
          deposit_mode: Database["public"]["Enums"]["amount_mode"]
          deposit_value: number
          detail_level: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents: number
          discount_mode: Database["public"]["Enums"]["amount_mode"]
          discount_value: number
          estimated_cost_cents: number
          expires_at: string | null
          id: string
          internal_notes: string | null
          issued_at: string | null
          margin_bp: number
          margin_cents: number
          notes_to_client: string | null
          pdf_document_id: string | null
          pricing_bp: number
          pricing_mode: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id: string
          revised_from_estimate_id: string | null
          status: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents: number
          superseded_by_estimate_id: string | null
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          terms: string | null
          title: string | null
          total_cents: number
          updated_at: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "estimate"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      project_billing_position: {
        Args: { p_company_id: string; p_project_id: string }
        Returns: {
          billed_cents: number
          billed_tax_cents: number
          contract_tax_cents: number
          contract_total_cents: number
        }[]
      }
      project_status_allowed: {
        Args: {
          p_facts: Json
          p_from: Database["public"]["Enums"]["project_status"]
          p_to: Database["public"]["Enums"]["project_status"]
        }
        Returns: string
      }
      project_transition_facts: {
        Args: { p_project_id: string }
        Returns: Json
      }
      purge_change_order: { Args: { p_id: string }; Returns: number }
      purge_company_audit: { Args: { p_company_id: string }; Returns: number }
      purge_document: { Args: { p_document_id: string }; Returns: number }
      purge_evidence_packets: {
        Args: { p_project_id: string }
        Returns: number
      }
      purge_invoice: { Args: { p_id: string }; Returns: number }
      purge_project_phases: { Args: { p_project_id: string }; Returns: number }
      purge_project_photos: { Args: { p_project_id: string }; Returns: number }
      purge_share_link: { Args: { p_share_link_id: string }; Returns: number }
      purge_signatures: { Args: { p_document_id: string }; Returns: number }
      purge_sync_receipts: { Args: { p_company_id: string }; Returns: number }
      recompute_invoice_payments: {
        Args: { p_invoice_id: string }
        Returns: {
          amount_paid_cents: number
          balance_cents: number | null
          billed_before_cents: number | null
          company_id: string
          contract_total_cents: number | null
          created_at: string
          created_by: string | null
          credited_cents: number
          credits_invoice_id: string | null
          due_date: string | null
          estimate_id: string | null
          id: string
          issue_date: string | null
          issued_at: string | null
          kind: Database["public"]["Enums"]["invoice_kind"]
          last_reminded_at: string | null
          notes: string | null
          number: number | null
          number_text: string | null
          pdf_document_id: string | null
          project_id: string
          status: Database["public"]["Enums"]["invoice_status"]
          subtotal_cents: number
          tax_portion_cents: number
          terms: string | null
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
          write_off_reason: string | null
          written_off_at: string | null
          written_off_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "invoice"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      recompute_phase_estimates: {
        Args: { p_company_id: string; p_project_id: string }
        Returns: undefined
      }
      record_document: {
        Args: {
          p_actor?: string
          p_byte_size: number
          p_company_id: string
          p_kind: Database["public"]["Enums"]["document_kind"]
          p_number: number
          p_related_id: string
          p_sha256: string
          p_storage_path: string
          p_version: number
        }
        Returns: {
          byte_size: number
          company_id: string
          created_at: string
          generated_at: string
          generated_by: string | null
          id: string
          kind: Database["public"]["Enums"]["document_kind"]
          number: number
          number_text: string
          related_id: string
          sha256: string
          storage_path: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "document"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_offline_payment: {
        Args: {
          p_actor: string
          p_amount: number
          p_company_id: string
          p_invoice_id: string
          p_method: Database["public"]["Enums"]["payment_method"]
          p_received_on: string
          p_reference: string
        }
        Returns: {
          amount_cents: number
          company_id: string
          created_at: string
          failed_at: string | null
          failure_reason: string | null
          fee_cents: number | null
          id: string
          invoice_id: string
          method: Database["public"]["Enums"]["payment_method"]
          net_cents: number | null
          paid_at: string | null
          raw_event_id: string | null
          receipt_document_id: string | null
          received_on: string | null
          recorded_by: string | null
          reference: string | null
          refunded_cents: number
          source: string
          status: Database["public"]["Enums"]["payment_status"]
          stripe_balance_transaction_id: string | null
          stripe_charge_id: string | null
          stripe_checkout_session_id: string | null
          stripe_payment_intent_id: string | null
          surcharge_cents: number
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "payment"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_offline_refund: {
        Args: {
          p_actor: string
          p_amount: number
          p_company_id: string
          p_payment_id: string
          p_reason: string
        }
        Returns: {
          amount_cents: number
          company_id: string
          created_at: string
          failed_at: string | null
          failure_reason: string | null
          fee_cents: number | null
          id: string
          invoice_id: string
          method: Database["public"]["Enums"]["payment_method"]
          net_cents: number | null
          paid_at: string | null
          raw_event_id: string | null
          receipt_document_id: string | null
          received_on: string | null
          recorded_by: string | null
          reference: string | null
          refunded_cents: number
          source: string
          status: Database["public"]["Enums"]["payment_status"]
          stripe_balance_transaction_id: string | null
          stripe_charge_id: string | null
          stripe_checkout_session_id: string | null
          stripe_payment_intent_id: string | null
          surcharge_cents: number
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "payment"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      record_share_link_view: {
        Args: {
          p_ip: unknown
          p_referer: string
          p_token_hash: string
          p_user_agent: string
        }
        Returns: {
          company_id: string
          document_id: string
          share_link_id: string
          status: string
        }[]
      }
      record_signature: {
        Args: {
          p_audit_json: Json
          p_company_id: string
          p_consent_accepted_at: string
          p_consent_version: string
          p_document_id: string
          p_document_sha256: string
          p_intent_version: string
          p_ip: unknown
          p_method: Database["public"]["Enums"]["signature_method"]
          p_share_link_id: string
          p_signature_image_path: string
          p_signer_email: string
          p_signer_name: string
          p_signer_role: Database["public"]["Enums"]["signer_role"]
          p_signer_user_id: string
          p_typed_name: string
          p_user_agent: string
        }
        Returns: {
          audit_json: NonNullable<Json>
          company_id: string
          consent_accepted_at: string
          consent_shown_version: string
          created_at: string
          document_id: string
          document_sha256: string
          id: string
          intent_statement_version: string
          ip: unknown
          method: Database["public"]["Enums"]["signature_method"]
          share_link_id: string | null
          signature_image_path: string | null
          signed_at: string
          signer_email: string
          signer_name: string
          signer_role: Database["public"]["Enums"]["signer_role"]
          signer_user_id: string | null
          typed_name: string | null
          user_agent: string | null
        }
        SetofOptions: {
          from: "*"
          to: "signature"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      save_change_order_draft: {
        Args: {
          p_actor: string
          p_company_id: string
          p_fields: Json
          p_id: string
          p_lines: Json
          p_totals: Json
        }
        Returns: {
          capture_photo_path: string | null
          captured_offline: boolean
          captured_via: string
          client_capture_id: string | null
          client_signature_id: string | null
          company_id: string
          created_at: string
          created_by: string | null
          declined_at: string | null
          description: string | null
          estimate_id: string
          id: string
          issued_at: string | null
          new_contract_cents: number | null
          number: number
          original_contract_cents: number | null
          pdf_document_id: string | null
          prior_changes_cents: number | null
          project_id: string
          reason: Database["public"]["Enums"]["change_order_reason"]
          schedule_impact_days: number
          status: Database["public"]["Enums"]["change_order_status"]
          subtotal_cents: number
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          title: string
          total_cents: number
          updated_at: string
          void_reason: string | null
          voided_at: string | null
          voided_by: string | null
        }
        SetofOptions: {
          from: "*"
          to: "change_order"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      save_estimate_draft: {
        Args: {
          p_actor: string
          p_company_id: string
          p_estimate_id: string
          p_header: Json
          p_lines: Json
          p_profit: Json
          p_totals: Json
        }
        Returns: {
          balance_due_cents: number
          company_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          deposit_due_cents: number
          deposit_mode: Database["public"]["Enums"]["amount_mode"]
          deposit_value: number
          detail_level: Database["public"]["Enums"]["estimate_detail_level"]
          discount_cents: number
          discount_mode: Database["public"]["Enums"]["amount_mode"]
          discount_value: number
          estimated_cost_cents: number
          expires_at: string | null
          id: string
          internal_notes: string | null
          issued_at: string | null
          margin_bp: number
          margin_cents: number
          notes_to_client: string | null
          pdf_document_id: string | null
          pricing_bp: number
          pricing_mode: Database["public"]["Enums"]["estimate_pricing_mode"]
          project_id: string
          revised_from_estimate_id: string | null
          status: Database["public"]["Enums"]["estimate_status"]
          subtotal_cents: number
          superseded_by_estimate_id: string | null
          tax_cents: number
          tax_rate_bp: number
          taxable_subtotal_cents: number
          terms: string | null
          title: string | null
          total_cents: number
          updated_at: string
          version: number
        }
        SetofOptions: {
          from: "*"
          to: "estimate"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      set_phase_estimate_lines: {
        Args: {
          p_actor: string
          p_assignments: Json
          p_company_id: string
          p_project_id: string
        }
        Returns: number
      }
      start_phase_timer: {
        Args: {
          p_company_id: string
          p_created_offline?: boolean
          p_note: string
          p_phase_id: string
          p_user_id: string
        }
        Returns: Json
      }
      stop_phase_timer: {
        Args: { p_company_id: string; p_user_id: string }
        Returns: {
          company_id: string
          created_at: string
          created_by: string | null
          created_offline: boolean
          deleted_at: string | null
          deleted_by: string | null
          duration_minutes: number | null
          ended_at: string | null
          id: string
          note: string | null
          phase_id: string
          project_id: string
          source: Database["public"]["Enums"]["time_entry_source"]
          started_at: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "time_entry"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      transition_project: {
        Args: {
          p_actor: string
          p_company_id: string
          p_project_id: string
          p_to: Database["public"]["Enums"]["project_status"]
        }
        Returns: Json
      }
    }
    Enums: {
      amount_mode: "percent" | "fixed"
      assembly_driver_unit: "sq_ft" | "lin_ft" | "ea" | "sq" | "opening"
      catalog_item_kind:
        | "labor"
        | "material"
        | "equipment"
        | "subcontract"
        | "other"
      catalog_item_unit:
        | "ea"
        | "sq_ft"
        | "lin_ft"
        | "sq"
        | "hour"
        | "day"
        | "load"
      change_order_reason:
        | "client_request"
        | "site_condition"
        | "code_requirement"
        | "hidden_damage"
        | "material_substitution"
        | "other"
      change_order_status: "draft" | "issued" | "approved" | "declined" | "void"
      document_kind:
        | "estimate"
        | "change_order"
        | "invoice"
        | "signed_copy"
        | "receipt"
        | "credit_note"
        | "evidence_packet"
      estimate_detail_level: "itemized" | "summary"
      estimate_pricing_mode: "markup" | "margin"
      estimate_status:
        | "draft"
        | "issued"
        | "approved"
        | "declined"
        | "expired"
        | "superseded"
      invoice_kind:
        | "deposit"
        | "progress"
        | "final"
        | "standalone"
        | "credit_note"
      invoice_status:
        | "draft"
        | "issued"
        | "partially_paid"
        | "paid"
        | "void"
        | "written_off"
      packet_scope: "project" | "dates" | "phase"
      payment_method:
        | "card"
        | "ach"
        | "check"
        | "cash"
        | "card_external"
        | "other"
      payment_status: "pending" | "succeeded" | "failed" | "canceled"
      phase_status: "not_started" | "in_progress" | "blocked" | "complete"
      photo_session_kind:
        | "before"
        | "progress"
        | "after"
        | "issue"
        | "hidden_condition"
        | "completion"
      project_status:
        | "lead"
        | "estimating"
        | "approved"
        | "scheduled"
        | "in_progress"
        | "complete"
        | "closed"
        | "lost"
      rounding_rule: "exact" | "up_to_unit" | "up_to_package"
      signature_method: "drawn" | "typed"
      signer_role: "client" | "contractor"
      time_entry_source: "timer" | "manual"
      user_role: "owner" | "admin" | "crew"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      amount_mode: ["percent", "fixed"],
      assembly_driver_unit: ["sq_ft", "lin_ft", "ea", "sq", "opening"],
      catalog_item_kind: [
        "labor",
        "material",
        "equipment",
        "subcontract",
        "other",
      ],
      catalog_item_unit: ["ea", "sq_ft", "lin_ft", "sq", "hour", "day", "load"],
      change_order_reason: [
        "client_request",
        "site_condition",
        "code_requirement",
        "hidden_damage",
        "material_substitution",
        "other",
      ],
      change_order_status: ["draft", "issued", "approved", "declined", "void"],
      document_kind: [
        "estimate",
        "change_order",
        "invoice",
        "signed_copy",
        "receipt",
        "credit_note",
        "evidence_packet",
      ],
      estimate_detail_level: ["itemized", "summary"],
      estimate_pricing_mode: ["markup", "margin"],
      estimate_status: [
        "draft",
        "issued",
        "approved",
        "declined",
        "expired",
        "superseded",
      ],
      invoice_kind: [
        "deposit",
        "progress",
        "final",
        "standalone",
        "credit_note",
      ],
      invoice_status: [
        "draft",
        "issued",
        "partially_paid",
        "paid",
        "void",
        "written_off",
      ],
      packet_scope: ["project", "dates", "phase"],
      payment_method: [
        "card",
        "ach",
        "check",
        "cash",
        "card_external",
        "other",
      ],
      payment_status: ["pending", "succeeded", "failed", "canceled"],
      phase_status: ["not_started", "in_progress", "blocked", "complete"],
      photo_session_kind: [
        "before",
        "progress",
        "after",
        "issue",
        "hidden_condition",
        "completion",
      ],
      project_status: [
        "lead",
        "estimating",
        "approved",
        "scheduled",
        "in_progress",
        "complete",
        "closed",
        "lost",
      ],
      rounding_rule: ["exact", "up_to_unit", "up_to_package"],
      signature_method: ["drawn", "typed"],
      signer_role: ["client", "contractor"],
      time_entry_source: ["timer", "manual"],
      user_role: ["owner", "admin", "crew"],
    },
  },
} as const
