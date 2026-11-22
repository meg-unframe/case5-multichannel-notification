
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "graphql_public": {
          Tables: {
            [_ in never]: never
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "graphql":
{ Args: { "extensions"?: Json,"operationName"?: string,"query"?: string,"variables"?: Json }; Returns: Json
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        },"public": {
          Tables: {
            "gmail_sync_state": {
                  Row: {
                    "created_at": string,"email_address": string,"last_history_id": number | null,"updated_at": string,"watch_expiration": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email_address": string,"last_history_id"?: number | null,"updated_at"?: string,"watch_expiration"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"email_address"?: string,"last_history_id"?: number | null,"updated_at"?: string,"watch_expiration"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"inquiries": {
                  Row: {
                    "attempts": number,"body": string,"category": string | null,"classified_at": string | null,"confidence": number | null,"created_at": string,"external_id": string,"id": string,"last_error": string | null,"lock_token": string | null,"locked_until": string | null,"next_attempt_at": string,"notified_at": string | null,"reason": string | null,"received_at": string,"sender": string | null,"source": string,"status": string,"subject": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"body": string,"category"?: string | null,"classified_at"?: string | null,"confidence"?: number | null,"created_at"?: string,"external_id": string,"id"?: string,"last_error"?: string | null,"lock_token"?: string | null,"locked_until"?: string | null,"next_attempt_at"?: string,"notified_at"?: string | null,"reason"?: string | null,"received_at": string,"sender"?: string | null,"source": string,"status"?: string,"subject"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"body"?: string,"category"?: string | null,"classified_at"?: string | null,"confidence"?: number | null,"created_at"?: string,"external_id"?: string,"id"?: string,"last_error"?: string | null,"lock_token"?: string | null,"locked_until"?: string | null,"next_attempt_at"?: string,"notified_at"?: string | null,"reason"?: string | null,"received_at"?: string,"sender"?: string | null,"source"?: string,"status"?: string,"subject"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"notifications": {
                  Row: {
                    "attempts": number,"channel": string,"created_at": string,"external_ref": string | null,"id": string,"inquiry_id": string,"last_error": string | null,"sent_at": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"channel": string,"created_at"?: string,"external_ref"?: string | null,"id"?: string,"inquiry_id": string,"last_error"?: string | null,"sent_at"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "attempts"?: number,"channel"?: string,"created_at"?: string,"external_ref"?: string | null,"id"?: string,"inquiry_id"?: string,"last_error"?: string | null,"sent_at"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "notifications_inquiry_id_fkey"
      columns: ["inquiry_id"]
isOneToOne: false
      referencedRelation: "inquiries"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "advance_gmail_history":
{ Args: { "p_email": string,"p_history_id": number }; Returns: number
                           },
"begin_notification":
{ Args: { "p_channel": string,"p_inquiry_id": string }; Returns: boolean
                           },
"claim_jobs":
{ Args: { "p_complaint_overdue_seconds"?: number,"p_limit"?: number,"p_lock_seconds"?: number }; Returns: {
              "attempts": number,
"body": string,
"category": string | null,
"classified_at": string | null,
"confidence": number | null,
"created_at": string,
"external_id": string,
"id": string,
"last_error": string | null,
"lock_token": string | null,
"locked_until": string | null,
"next_attempt_at": string,
"notified_at": string | null,
"reason": string | null,
"received_at": string,
"sender": string | null,
"source": string,
"status": string,
"subject": string | null,
"updated_at": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "inquiries"
        isOneToOne: false
        isSetofReturn: true
      } },
"enqueue_inquiry":
{ Args: { "p_body": string,"p_external_id": string,"p_received_at": string,"p_sender"?: string,"p_source": string,"p_subject"?: string }; Returns: {
              "inquiry_id": string,"inserted": boolean
            }[]
                           },
"finish_notification":
{ Args: { "p_channel": string,"p_error"?: string,"p_external_ref"?: string,"p_inquiry_id": string,"p_ok": boolean }; Returns: boolean
                           },
"invoke_tick":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"mark_failed":
{ Args: { "p_error": string,"p_id": string,"p_lock_token": string,"p_max_attempts"?: number }; Returns: string
                           },
"mark_notified":
{ Args: { "p_id": string,"p_lock_token": string }; Returns: boolean
                           },
"overdue_unnotified":
{ Args: { "p_minutes"?: number }; Returns: {
              "attempts": number,
"body": string,
"category": string | null,
"classified_at": string | null,
"confidence": number | null,
"created_at": string,
"external_id": string,
"id": string,
"last_error": string | null,
"lock_token": string | null,
"locked_until": string | null,
"next_attempt_at": string,
"notified_at": string | null,
"reason": string | null,
"received_at": string,
"sender": string | null,
"source": string,
"status": string,
"subject": string | null,
"updated_at": string
            }[]
                          SetofOptions: {
        from: "*"
        to: "inquiries"
        isOneToOne: false
        isSetofReturn: true
      } },
"record_classification":
{ Args: { "p_category": string,"p_confidence": number,"p_id": string,"p_lock_token": string,"p_reason": string }; Returns: boolean
                           },
"record_gmail_watch":
{ Args: { "p_email": string,"p_expiration": string,"p_history_id": number }; Returns: undefined
                           }
          }
          Enums: {
            [_ in never]: never
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "graphql_public": {
          Enums: {
            
          }
        },"public": {
          Enums: {
            
          }
        }
} as const
