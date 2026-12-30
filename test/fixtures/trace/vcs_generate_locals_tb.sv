// SPDX-License-Identifier: MPL-2.0
package trace_lanes;
  localparam int LANES = 4;
  typedef enum logic [1:0] { OFF, BYPASS, INVERT } mode_t;
  typedef logic [0:LANES-1] mask_t;
  typedef mode_t [0:LANES-1] modes_t;
  localparam logic ENABLE = 1'b1;
  function automatic logic any_inverted(modes_t modes, mask_t mask);
    for (int unsigned i = 0; i < LANES; i++)
      if (mask[i] && modes[i] == INVERT) return 1'b1;
    return 1'b0;
  endfunction
endpackage

module local_inverter(input logic d, output logic q);
  assign q = ~d;
endmodule

module generated_lanes #(
  parameter trace_lanes::mask_t Mask = '0,
  parameter trace_lanes::mask_t SilentMask = '1,
  parameter trace_lanes::modes_t Modes = '{default:trace_lanes::OFF}
) (
  input logic [3:0] data,
  input logic [1:0] select_mode,
  output logic [3:0] copy,
  output wire [3:0] gated,
  output wire [3:0] monitored,
  output wire inverted, silent
);
  import trace_lanes::*;
  for (genvar lane = 0; lane < LANES; lane++) begin : rows
    logic direct, returned, internal_only, expression;
    assign direct = data[lane];
    assign internal_only = returned;
    assign monitored[lane] = internal_only;
    local_inverter u_direct(.d(direct), .q(returned));
    assign expression = data[lane];
    local_inverter u_expr(.d(expression & select_mode[0]), .q());
    always_comb begin : compute
      logic sample;
      sample = data[lane] ^ (select_mode == INVERT);
      copy[lane] = sample & ENABLE;
    end
    if (Mask[lane] && Modes[lane] == trace_lanes::BYPASS) begin : forward
      assign gated[lane] = copy[lane];
    end else if (Mask[lane] && Modes[lane] == trace_lanes::INVERT) begin : invert
      assign gated[lane] = ~copy[lane];
    end
  end
  if (trace_lanes::any_inverted(Modes, Mask)) begin : active_group
    assign inverted = ~data[2];
  end
  if (trace_lanes::any_inverted(Modes, SilentMask)) begin : disabled_group
    assign silent = ~data[1];
  end
endmodule

module generate_locals_tb;
  import trace_lanes::*;
  logic [3:0] data;
  logic [1:0] select_mode;
  wire [3:0] copy, gated, monitored;
  wire inverted, silent;
  generated_lanes #(.Mask(4'b1011), .SilentMask(4'b1001),
                    .Modes({BYPASS, INVERT, INVERT, OFF})) dut(.*);
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, generate_locals_tb);
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, generate_locals_tb);
    end
    data = 4'b0000;
    select_mode = BYPASS;
    #2 data = 4'b0100;
    #2 select_mode = INVERT;
    #2 data = 4'b10xz;
    #2 $finish;
  end
endmodule
