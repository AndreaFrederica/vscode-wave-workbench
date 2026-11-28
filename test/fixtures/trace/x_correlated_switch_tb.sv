`timescale 1ns/100ps
module x_correlated_switch_tb;
  logic en = 0;
  wire series_net, middle, one = 1'b1;
  tranif1 series_high(series_net, middle, en);
  tranif0 series_low(middle, one, en);

  wire parallel_net, bypass, other_one = 1'b1;
  tranif1 parallel_high(parallel_net, bypass, en);
  tranif0 parallel_low(parallel_net, bypass, en);
  tranif0 shared_low(bypass, other_one, en);

  logic pair_en = 0;
  wire distinct_net, distinct_zero = 1'b0, distinct_one = 1'b1;
  tranif1 distinct_high(distinct_net, distinct_one, en);
  tranif0 distinct_low(distinct_net, distinct_zero, en);

  wire together_net, together_zero = 1'b0, together_one = 1'b1;
  tranif1 together_high(together_net, together_one, pair_en);
  tranif1 together_low(together_net, together_zero, pair_en);

  always @(distinct_net or together_net)
    $display("pair %0t en=%b pair_en=%b distinct=%v together=%v",
             $time, en, pair_en, distinct_net, together_net);

  always @(series_net or parallel_net)
    $display("probe %0t control=%b series=%v parallel=%v", $time, en, series_net, parallel_net);

  logic highz_en = 0, highz_value = 1'bz;
  wire highz_middle, highz_far, highz_one = 1'b1;
  assign highz_far = highz_value;
  tranif1 highz_high(highz_middle, highz_far, highz_en);
  tranif0 highz_low(highz_middle, highz_one, highz_en);

  always @(highz_middle)
    $display("highz %0t control=%b far=%b middle=%v", $time, highz_en, highz_value, highz_middle);

  wire [5:4] held_down;
  wire [1:2] held_up;
  wire held_down_far = highz_value, held_down_one = 1'b1;
  wire held_up_far = highz_value, held_up_one = 1'b1;
  logic neighbor = 0;
  assign held_down[4] = neighbor;
  assign held_up[2] = neighbor;
  tranif1 held_down_high(held_down[5], held_down_far, highz_en);
  tranif0 held_down_low(held_down[5], held_down_one, highz_en);
  tranif1 held_up_high(held_up[1], held_up_far, highz_en);
  tranif0 held_up_low(held_up[1], held_up_one, highz_en);

  always @(held_down)
    $display("held vector %0t bit=%v neighbor=%b", $time, held_down[5], held_down[4]);

  initial begin
    #11 neighbor = 1;
    #3 neighbor = 0;
  end

  integer onset_phase = 0;
  initial begin
    if ($test$plusargs("held_prefix_tick")) begin
      onset_phase = 1;
      #9 highz_en = 1'bx;
      #1 highz_value = 0;
    end else begin
      #10 highz_en = 1'bx;
    end
    if ($test$plusargs("onset_tick_highz"))
      highz_value <= 0;
    if ($test$plusargs("repeated_onset_tick")) begin
      #6 highz_en = 0;
    end else if ($test$plusargs("hold_highz_x")) begin
      #3 highz_value = 0;
      if ($test$plusargs("same_tick_highz")) begin
        highz_value <= 1'bz;
        #3 highz_en = 0;
      end else begin
        #2 highz_value = 1'bz;
        #1 highz_en = 0;
      end
    end else begin
      #2 highz_en = 1;
      #1 highz_value = 0;
      #1 highz_en = 1'bx;
      #2 highz_en = 0;
    end
  end

  always @(highz_middle) begin
    if ($time == 10 && $test$plusargs("repeated_onset_tick")) begin
      case (onset_phase)
        0: if (highz_middle === 1'bx) begin
          onset_phase = 1;
          highz_value <= 0;
        end
        1: begin
          onset_phase = 2;
          highz_en <= 1;
        end
        2: if (highz_middle === 1'b0) begin
          onset_phase = 3;
          highz_en <= 1'bx;
        end
        3: if (highz_middle === 1'bx) begin
          onset_phase = 4;
          highz_value <= 1'bz;
        end
      endcase
    end
  end

  initial begin
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_correlated_switch_tb, "+all");
    #5 en = 1;
    #5 en = 1'bx;
    pair_en = 1'bx;
    #5 en = 1'bz;
    #5 en = 0;
    pair_en = 1;
    #5 $finish;
  end
endmodule
