`timescale 1ns/1ns
module x_cause_evidence_tb;
  reg startup_plain;
  integer startup_integer;
  reg startup_storage;
  reg [0:0] mem [0:1];
  wire startup_mem = mem[0];
  wire known_mem = mem[1];
  wire constant_x = 1'bx;
  reg comb_two;
  reg direct_init = 0, clk = 0, clocked_x, comb_x, clock_data = 0, comb_input = 0;
  reg forced = 0;
  wire forced_net = 1'b0;
  reg skipped_force = 0;
  reg startup_init = 1'bx;
  tri bus;
  assign bus = 1'b0;
  assign bus = 1'b1;
  wire floating;
  wire known = 1'b0;
  always @(posedge clk) begin
    clocked_x <= clock_data;
    startup_storage <= 0;
  end
  always @* comb_x = comb_input ? 1'bx : 1'b0;
  always_comb comb_two = comb_input ? 1'b0 : 1'bx;
  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_cause_evidence_tb, "+all");
    $fsdbDumpMDA(0, x_cause_evidence_tb);
    #2 clk = 1; mem[1] = 1'b1;
    #1 direct_init = 1'bx;
    #1 clk = 0; clock_data = 1'bx;
    #1 clk = 1; comb_input = 1;
    #2 force forced = 1'bx; force forced_net = 1'bx;
    if (clk === 1'b0) force skipped_force = 1'bx;
    #1 release forced; release forced_net;
    #1 forced = 1'bx;
    #4 $finish;
  end
endmodule
